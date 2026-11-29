const { randomUUID, createHmac } = require('crypto');
const {
  api,
  bearer,
  resetDb,
  registerOwner,
  setupRestaurant,
  sequelize,
} = require('../helpers');
const { Order } = require('../../src/models');
const payway = require('../../src/modules/payments/payway');
let owner, restaurant;

beforeEach(async () => {
  await resetDb();
  owner = await registerOwner('Payment cafe');
  restaurant = await setupRestaurant(owner.token);
  jest.spyOn(global, 'fetch').mockImplementation(async (_url, options) => ({
    ok: true,
    json: async () => ({
      status: { code: '00', tran_id: options.body.get('tran_id') },
      qrImage: 'data:image/png;base64,iVBORw0KGgo=',
      abapay_deeplink: 'abamobilebank://ababank.com?type=payway',
    }),
  }));
  process.env.PAYWAY_ENV = 'sandbox';
  process.env.PAYWAY_MERCHANT_ID = 'test-merchant';
  process.env.PAYWAY_API_KEY = 'test-key-never-use-with-a-real-bank';
  process.env.PAYWAY_RESTAURANT_ID = String(owner.restaurant.restaurant_id);
});
afterEach(() => jest.restoreAllMocks());
afterAll(async () => {
  await sequelize.close();
});

const place = (method = 'COUNTER', requestId = randomUUID()) =>
  api()
    .post('/api/v1/public/orders')
    .send({
      qr_token: restaurant.qrToken,
      client_request_id: requestId,
      payment_method: method,
      items: [{ item_id: restaurant.latte.item_id, quantity: 1 }],
    });
const start = (token) => api().post(`/api/v1/payments/orders/${token}/checkout`);
const verify = (token) => api().post(`/api/v1/payments/orders/${token}/verify`);
async function stored(token) {
  return Order.findOne({ where: { public_token: token } });
}
function approval(order, overrides = {}) {
  return {
    status: { code: '00', tran_id: order.payment_transaction_id },
    data: {
      payment_status_code: 0,
      payment_status: 'APPROVED',
      original_amount: 3.5,
      payment_amount: 3.5,
      payment_currency: 'USD',
      refund_amount: 0,
      ...overrides,
    },
  };
}
test('menu advertises configured methods; selection persists; unknown methods fail', async () => {
  const menu = await api().get(`/api/v1/public/menu/${restaurant.qrToken}`);
  expect(menu.body.data.payment_methods.map((m) => m.id)).toEqual(['COUNTER', 'ABA_KHQR']);
  expect((await place('UNSUPPORTED')).status).toBe(400);
  const result = await place('ABA_KHQR');
  expect(result.status).toBe(201);
  expect((await stored(result.body.data.public_token)).payment_method).toBe('ABA_KHQR');
  delete process.env.PAYWAY_API_KEY;
  expect((await place('ABA_KHQR')).status).toBe(409);
});

test('counter order cannot initiate ABA checkout; bad order tokens are rejected', async () => {
  const order = (await place()).body.data;
  expect((await start(order.public_token)).status).toBe(409);
  expect((await start('invalid')).status).toBe(404);
});

test('concurrent checkout creates one persistent transaction and signs database amount', async () => {
  const requestId = randomUUID();
  const result = await place('ABA_KHQR', requestId);
  const token = result.body.data.public_token;
  expect((await place('ABA_KHQR', requestId)).body.data.public_token).toBe(token);
  const [a, b] = await Promise.all([start(token), start(token)]);
  expect(a.status).toBe(200);
  expect(b.status).toBe(200);
  expect(a.body.data.transaction_id).toBe(b.body.data.transaction_id);
  expect(a.body.data.qr_image).toMatch(/^data:image\/png;base64,/);
  expect(global.fetch).toHaveBeenCalledTimes(1);
  const fields = Object.fromEntries(global.fetch.mock.calls[0][1].body);
  expect(fields.amount).toBe('3.50');
  expect(fields.payment_option).toBe('abapay_khqr_deeplink');
  expect(JSON.stringify(a.body)).not.toContain(process.env.PAYWAY_API_KEY);
  expect(a.body.data.fields).toBeUndefined();
  expect((await stored(token)).payment_checkout_data.qr_image).toBe(a.body.data.qr_image);
});

test('unverified, wrong-amount, and wrong-currency responses cannot mark paid', async () => {
  const token = (await place('ABA_KHQR')).body.data.public_token;
  await start(token);
  const order = await stored(token);
  const check = jest.spyOn(payway, 'checkTransaction');
  check.mockResolvedValue({ status: { code: '00' }, data: { payment_status: 'PENDING' } });
  expect((await verify(token)).body.data.status).toBe('UNPAID');
  check.mockResolvedValue(approval(order, { payment_amount: 0.01 }));
  expect((await verify(token)).status).toBe(409);
  check.mockResolvedValue(approval(order, { payment_currency: 'KHR' }));
  expect((await verify(token)).status).toBe(409);
  expect((await stored(token)).payment_status).toBe('UNPAID');
});

test('approved result marks paid once and retries never initiate a second charge', async () => {
  const token = (await place('ABA_KHQR')).body.data.public_token;
  await start(token);
  const order = await stored(token);
  const check = jest.spyOn(payway, 'checkTransaction').mockResolvedValue(approval(order));
  expect((await verify(token)).body.data.status).toBe('PAID');
  const paidAt = (await stored(token)).paid_at;
  expect((await verify(token)).body.data.status).toBe('PAID');
  expect((await stored(token)).paid_at).toEqual(paidAt);
  expect(check).toHaveBeenCalledTimes(1);
  expect((await start(token)).status).toBe(409);
});

test('callback requires signature and independent ABA verification; replays are harmless', async () => {
  const token = (await place('ABA_KHQR')).body.data.public_token;
  await start(token);
  const order = await stored(token);
  const body = { tran_id: order.payment_transaction_id, status: '0', payment_amount: 3.5 };
  const url = '/api/v1/payments/callback';
  expect((await api().post(url).send(body)).status).toBe(401);
  const signature = createHmac('sha512', process.env.PAYWAY_API_KEY)
    .update(
      Object.keys(body)
        .sort()
        .map((k) => String(body[k]))
        .join(''),
    )
    .digest('base64');
  const check = jest.spyOn(payway, 'checkTransaction').mockResolvedValue(approval(order));
  expect((await api().post(url).set('X-PayWay-HMAC-SHA512', signature).send(body)).status).toBe(
    200,
  );
  expect((await api().post(url).set('X-PayWay-HMAC-SHA512', signature).send(body)).status).toBe(
    200,
  );
  expect(check).toHaveBeenCalledTimes(1);
  expect((await stored(token)).payment_status).toBe('PAID');
});

test('actual provider transport signs requests and handles outages without approving', async () => {
  const token = (await place('ABA_KHQR')).body.data.public_token;
  await start(token);
  const order = await stored(token);
  const fetchMock = jest
    .spyOn(global, 'fetch')
    .mockResolvedValue({ ok: true, json: async () => approval(order) });
  expect((await verify(token)).body.data.status).toBe('PAID');
  const [url, options] = fetchMock.mock.calls.at(-1);
  expect(url).toContain('checkout-sandbox.payway.com.kh');
  const fields = JSON.parse(options.body);
  expect(fields.hash).toBe(
    createHmac('sha512', process.env.PAYWAY_API_KEY)
      .update(fields.req_time + fields.merchant_id + fields.tran_id)
      .digest('base64'),
  );
});

test('expired payment and cancellation during a bank attempt are blocked', async () => {
  const token = (await place('ABA_KHQR')).body.data.public_token;
  await start(token);
  const order = await stored(token);
  await order.update({ payment_started_at: new Date(Date.now() - 31 * 60000) });
  expect((await start(token)).status).toBe(409);
  const cancel = await api()
    .patch(`/api/v1/orders/${order.order_id}/status`)
    .set(bearer(owner.token))
    .send({ status: 'CANCELLED', reason: 'Changed mind' });
  expect(cancel.status).toBe(409);
});

test('provider failure keeps the same durable transaction id for retry', async () => {
  const token = (await place('ABA_KHQR')).body.data.public_token;
  global.fetch.mockRejectedValueOnce(new Error('timeout'));
  expect((await start(token)).status).toBe(502);
  const first = await stored(token);
  expect(first.payment_transaction_id).toBeTruthy();
  expect(first.payment_checkout_data).toBeNull();
  expect((await start(token)).status).toBe(200);
  expect((await stored(token)).payment_transaction_id).toBe(first.payment_transaction_id);
});
test('unexpected HTML or unsafe QR data is rejected without marking paid', async () => {
  const token = (await place('ABA_KHQR')).body.data.public_token;
  global.fetch.mockResolvedValueOnce({
    ok: true,
    json: async () => {
      throw new Error('HTML');
    },
  });
  expect((await start(token)).status).toBe(502);
  const order = await stored(token);
  global.fetch.mockResolvedValueOnce({
    ok: true,
    json: async () => ({
      status: { code: '00', tran_id: order.payment_transaction_id },
      qrImage: 'data:text/html;base64,PHNjcmlwdD4=',
    }),
  });
  expect((await start(token)).status).toBe(502);
  expect((await stored(token)).payment_status).toBe('UNPAID');
});

test('retired manual payment method and personal QR endpoints are unavailable', async () => {
  expect((await place('MANUAL_KHQR')).status).toBe(400);
  const token = (await place()).body.data.public_token;
  expect((await api().get(`/api/v1/payments/manual-qr/${token}`)).status).toBe(404);
  expect(
    (
      await api()
        .post('/api/v1/payments/orders/1/manual-confirm')
        .set(bearer(owner.token))
        .send({ bank_reference: 'OLD-TEST', bank_checked: true })
    ).status,
  ).toBe(404);
});
