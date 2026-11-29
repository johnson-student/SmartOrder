const { randomBytes } = require('crypto');
const { sequelize, Order, Restaurant } = require('../../models');
const env = require('../../config/env');
const { notFound, conflict, AppError } = require('../../utils/AppError');
const { ORDER_TOKEN_RE } = require('../../utils/token');
const { inputToCents, parseCents } = require('../../utils/money');
const payway = require('./payway');

function methods(restaurantId, currency) {
  return [
    { id: 'COUNTER', label: 'Pay at the counter' },
    ...(payway.available(restaurantId, currency)
      ? [{ id: 'ABA_KHQR', label: 'ABA PAY / KHQR' }]
      : []),
  ];
}

async function findOrder(token, options = {}) {
  if (typeof token !== 'string' || !ORDER_TOKEN_RE.test(token))
    throw notFound('Order not found.', 'ORDER_NOT_FOUND');
  const order = await Order.findOne({ where: { public_token: token }, ...options });
  if (!order) throw notFound('Order not found.', 'ORDER_NOT_FOUND');
  return order;
}

const paymentDto = (order) => ({
  method: order.payment_method,
  status: order.payment_status,
  paid_at: order.paid_at,
  confirmation: order.payment_method === 'ABA_KHQR' ? 'PROVIDER' : null,
});

async function initiate(token) {
  const orderId = await sequelize.transaction(async (transaction) => {
    const order = await findOrder(token, { transaction, lock: transaction.LOCK.UPDATE });
    if (order.status === 'CANCELLED') throw conflict('This order was cancelled.');
    if (order.payment_method !== 'ABA_KHQR')
      throw conflict('This order is set to counter payment.');
    if (order.payment_status === 'PAID')
      throw conflict('This order is already paid.', 'ALREADY_PAID');
    const restaurant = await Restaurant.findByPk(order.restaurant_id, { transaction });
    payway.requireConfigured(order.restaurant_id, restaurant.currency);
    if (parseCents(order.total) <= 0) throw conflict('This order has no amount to pay.');
    if (restaurant.currency === 'KHR' && parseCents(order.total) % 100 !== 0) {
      throw conflict('KHR payments require a whole-riel order total.');
    }
    // One durable transaction ID per order. Concurrent clicks, retries, and server
    // restarts cannot produce a second transaction for the same order.
    if (!order.payment_transaction_id) {
      await order.update(
        { payment_transaction_id: randomBytes(10).toString('hex'), payment_started_at: new Date() },
        { transaction },
      );
    }
    // Never silently create another charge after an expired/unknown attempt.
    if (Date.now() - new Date(order.payment_started_at).getTime() > 30 * 60 * 1000) {
      throw conflict(
        'The payment window has expired. Ask staff to check this order before paying again.',
        'PAYMENT_EXPIRED',
      );
    }
    return order.order_id;
  });
  // Commit the durable transaction ID BEFORE calling the bank. A timeout must
  // never roll it back and allow a retry to create a different charge.
  return sequelize.transaction(async (transaction) => {
    const order = await Order.findByPk(orderId, { transaction, lock: transaction.LOCK.UPDATE });
    if (order.payment_status === 'PAID')
      throw conflict('This order is already paid.', 'ALREADY_PAID');
    const restaurant = await Restaurant.findByPk(order.restaurant_id, { transaction });
    // Hold the order lock while creating the QR so concurrent clicks call ABA once.
    // Cache the response in MySQL so reopening the page or restarting the server
    // reuses the exact same QR and transaction rather than creating another charge.
    if (!order.payment_checkout_data) {
      const checkout = await payway.createCheckout(order, restaurant.currency, env.frontendUrl);
      await order.update({ payment_checkout_data: checkout }, { transaction });
    }
    return {
      ...order.payment_checkout_data,
      expires_at: new Date(new Date(order.payment_started_at).getTime() + 30 * 60000).toISOString(),
    };
  });
}

async function verifyOrder(order) {
  if (order.payment_status === 'PAID' || !order.payment_transaction_id) return paymentDto(order);
  const restaurant = await Restaurant.findByPk(order.restaurant_id);
  const result = await payway.checkTransaction(
    order.payment_transaction_id,
    order.restaurant_id,
    restaurant.currency,
  );
  // Browser redirects and callback bodies never establish payment success.
  // Only the authenticated server-to-server result for our stored transaction can.
  const approved =
    result?.status?.code === '00' &&
    result.status.tran_id === order.payment_transaction_id &&
    result.data?.payment_status_code === 0 &&
    result.data.payment_status === 'APPROVED';
  if (!approved) return paymentDto(order);
  if (
    result.data.payment_currency !== restaurant.currency ||
    inputToCents(result.data.original_amount) !== parseCents(order.total) ||
    inputToCents(result.data.payment_amount) !== parseCents(order.total) ||
    Number(result.data.refund_amount) !== 0
  ) {
    throw new AppError(
      409,
      'PAYMENT_MISMATCH',
      'Payment amount or currency does not match this order. Ask staff for help.',
    );
  }
  return sequelize.transaction(async (transaction) => {
    const locked = await Order.findByPk(order.order_id, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (locked.payment_status !== 'PAID') {
      await locked.update({ payment_status: 'PAID', paid_at: new Date() }, { transaction });
    }
    return paymentDto(locked);
  });
}

const verify = async (token) => verifyOrder(await findOrder(token));

async function callback(body, signature) {
  payway.verifyCallback(body, signature);
  if (typeof body.tran_id !== 'string' || !/^[a-f0-9]{20}$/.test(body.tran_id))
    throw notFound('Payment not found.');
  const order = await Order.findOne({ where: { payment_transaction_id: body.tran_id } });
  if (!order) throw notFound('Payment not found.');
  await verifyOrder(order);
}

module.exports = { methods, initiate, verify, callback, paymentDto };
