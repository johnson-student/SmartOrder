const QRCode = require('qrcode');
const { createHmac, timingSafeEqual } = require('crypto');
const { AppError, unauthorized } = require('../../utils/AppError');

// Field order is defined by PayWay Purchase API, not alphabetical order.
const PURCHASE_FIELDS = [
  'req_time',
  'merchant_id',
  'tran_id',
  'amount',
  'items',
  'shipping',
  'firstname',
  'lastname',
  'email',
  'phone',
  'type',
  'payment_option',
  'return_url',
  'cancel_url',
  'continue_success_url',
  'return_deeplink',
  'currency',
  'custom_fields',
  'return_params',
  'payout',
  'lifetime',
  'additional_params',
  'google_pay_token',
  'skip_success_page',
];
const sign = (value, key) => createHmac('sha512', key).update(value).digest('base64');
const timestamp = () => new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);

function config() {
  const mode = process.env.PAYWAY_ENV || 'sandbox';
  if (!['sandbox', 'production'].includes(mode))
    throw new AppError(503, 'PAYMENT_UNAVAILABLE', 'Invalid PayWay environment.');
  return {
    merchantId: process.env.PAYWAY_MERCHANT_ID || '',
    apiKey: process.env.PAYWAY_API_KEY || '',
    restaurantId: Number(process.env.PAYWAY_RESTAURANT_ID),
    callbackUrl: process.env.PAYWAY_CALLBACK_URL || '',
    baseUrl:
      mode === 'production'
        ? 'https://checkout.payway.com.kh'
        : 'https://checkout-sandbox.payway.com.kh',
  };
}

function available(restaurantId, currency) {
  const settings = config();
  return !!(
    settings.merchantId &&
    settings.apiKey &&
    settings.restaurantId === restaurantId &&
    ['USD', 'KHR'].includes(currency)
  );
}

function requireConfigured(restaurantId, currency) {
  if (!available(restaurantId, currency)) {
    throw new AppError(
      503,
      'PAYMENT_UNAVAILABLE',
      'ABA KHQR is not configured for this restaurant. Please pay at the counter.',
    );
  }
  return config();
}

function checkoutForm(order, currency, frontendUrl) {
  const settings = requireConfigured(order.restaurant_id, currency);
  const returnPage = `${frontendUrl}/order/${order.public_token}`;
  const fields = {
    req_time: timestamp(),
    merchant_id: settings.merchantId,
    tran_id: order.payment_transaction_id,
    amount: String(order.total),
    type: 'purchase',
    payment_option: 'abapay_khqr_deeplink',
    currency,
    cancel_url: returnPage,
    continue_success_url: returnPage,
    lifetime: '30',
  };
  if (settings.callbackUrl)
    fields.return_url = Buffer.from(settings.callbackUrl).toString('base64');
  fields.hash = sign(PURCHASE_FIELDS.map((key) => fields[key] || '').join(''), settings.apiKey);
  fields.view_type = 'hosted_view';
  return { action: `${settings.baseUrl}/api/payment-gateway/v1/payments/purchase`, fields };
}

async function createCheckout(order, currency, frontendUrl) {
  const { action, fields } = checkoutForm(order, currency, frontendUrl);
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, String(value));
  let result;
  try {
    const response = await fetch(action, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw new Error('Provider HTTP error');
    result = await response.json();
  } catch {
    throw new AppError(
      502,
      'PAYMENT_PROVIDER_UNAVAILABLE',
      'ABA could not open the QR checkout. Please try again.',
    );
  }
  if (result?.status?.code !== '00' || result.status.tran_id !== order.payment_transaction_id) {
    const code = String(result?.status?.code || 'UNKNOWN');
    throw new AppError(
      502,
      'PAYMENT_CHECKOUT_REJECTED',
      code === '6'
        ? 'ABA rejected the server domain or IP. Ask ABA to approve the server IP.'
        : 'ABA could not create this QR payment. Contact the merchant.',
    );
  }
  let image = result.qrImage;
  if (!image && typeof result.qrString === 'string' && result.qrString.length <= 4096) {
    image = await QRCode.toDataURL(result.qrString, { width: 320, margin: 4 });
  }
  if (
    typeof image !== 'string' ||
    image.length > 2000000 ||
    !/^data:image\/png;base64,[A-Za-z0-9+/=\r\n]+$/.test(image)
  ) {
    throw new AppError(
      502,
      'PAYMENT_QR_MISSING',
      'ABA did not return a valid payment QR. Please contact the merchant.',
    );
  }
  let deeplink = null;
  try {
    const url = new URL(result.abapay_deeplink);
    if (url.protocol === 'abamobilebank:' && url.hostname === 'ababank.com') deeplink = url.href;
  } catch {
    /* A desktop QR remains usable without a mobile link. */
  }
  // Never forward raw provider data, request signatures or credentials to the browser.
  return {
    qr_image: image,
    aba_deeplink: deeplink,
    transaction_id: order.payment_transaction_id,
    sandbox: config().baseUrl.includes('sandbox'),
  };
}

async function checkTransaction(transactionId, restaurantId, currency) {
  const settings = requireConfigured(restaurantId, currency);
  const fields = {
    req_time: timestamp(),
    merchant_id: settings.merchantId,
    tran_id: transactionId,
  };
  fields.hash = sign(fields.req_time + fields.merchant_id + fields.tran_id, settings.apiKey);
  let result;
  try {
    const response = await fetch(
      `${settings.baseUrl}/api/payment-gateway/v1/payments/check-transaction-2`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(fields),
        signal: AbortSignal.timeout(10000),
      },
    );
    if (!response.ok) throw new Error('Provider HTTP error');
    result = await response.json();
  } catch {
    throw new AppError(
      502,
      'PAYMENT_PROVIDER_UNAVAILABLE',
      'Cannot check ABA payment right now. Please try again.',
    );
  }
  return result;
}

function verifyCallback(body, signature) {
  const { apiKey } = config();
  if (
    !apiKey ||
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    typeof signature !== 'string'
  ) {
    throw unauthorized('Invalid payment notification.');
  }
  const value = Object.keys(body)
    .sort()
    .map((key) => {
      const value = body[key];
      return typeof value === 'object' && value !== null
        ? JSON.stringify(value)
        : String(value ?? '');
    })
    .join('');
  const expected = Buffer.from(sign(value, apiKey));
  const received = Buffer.from(signature);
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) {
    throw unauthorized('Invalid payment notification.');
  }
}

module.exports = {
  available,
  requireConfigured,
  checkoutForm,
  createCheckout,
  checkTransaction,
  verifyCallback,
};
