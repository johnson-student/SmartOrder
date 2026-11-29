const router = require('express').Router();
const service = require('./payments.service');
const validate = require('../../middleware/validate');
const { publicLimiter, orderLimiter } = require('../../middleware/rateLimit');
const { orderTokenParam } = require('../public/public.schemas');
const { ok } = require('../../utils/response');

router.post('/callback', orderLimiter, async (req, res) => {
  await service.callback(req.body, req.get('X-PayWay-HMAC-SHA512'));
  res.sendStatus(200);
});
router.use(publicLimiter, orderLimiter);
router.post(
  '/orders/:orderToken/checkout',
  validate({ params: orderTokenParam }),
  async (req, res) => ok(res, await service.initiate(req.valid.params.orderToken)),
);
router.post('/orders/:orderToken/verify', validate({ params: orderTokenParam }), async (req, res) =>
  ok(res, await service.verify(req.valid.params.orderToken)),
);

module.exports = router;
