# Payment tasks: SCRUM-64 and SCRUM-67

## Implemented flow

Customers choose COUNTER or ABA_KHQR in the cart. The backend advertises only supported methods and stores the selected method with the order. Unknown methods are rejected. ABA is advertised only when merchant credentials and the matching restaurant ID are configured and currency is USD or KHR.

On the tracking page, Pay with ABA / KHQR requests an ABA-generated QR through the backend. The backend uses the database total, currency, and a persistent random transaction ID. SmartOrder displays the returned QR and ABA Mobile link. It polls the verification endpoint while the QR is open; customers can also click Check payment status. The API checks ABA server-to-server before marking the order paid. Neither a redirect nor an unverified callback can mark an order paid. Notifications require an HMAC signature and the same server verification. Matching transaction ID, amount, currency, approved status, and zero refund are required.

An order has one unique gateway transaction ID. A row lock serializes concurrent starts; retries reuse the ID. Repeated confirmations are idempotent. After 30 minutes initiation stops rather than risking a second charge. Staff cannot cancel an order once a bank attempt exists; an owner must reconcile/refund it outside this MVP. Refunds and creating replacement payment attempts are not implemented. Do not create a new order to work around a payment whose outcome is unknown.

## Setup and real sandbox verification

1. Register an ABA PayWay sandbox account. Obtain the Merchant ID and API key and arrange domain/IP approval with ABA.
2. Copy backend/.env.example to backend/.env; set the existing database and JWT settings plus PAYWAY_MERCHANT_ID, PAYWAY_API_KEY, and PAYWAY_RESTAURANT_ID. That ID must belong to the restaurant settled by the merchant. Only that restaurant gets online payment. Never commit real credentials.
3. Optionally configure PAYWAY_CALLBACK_URL to your publicly reachable, approved HTTPS API /api/v1/payments/callback. Localhost cannot receive bank callbacks; manual verification still works if the API can reach ABA.
4. Run npm run db:migrate in backend, then start backend and frontend normally.
5. Place a test order selecting ABA KHQR. Open hosted checkout, finish using ABA's sandbox process, return to tracking, and check the status. Confirm it becomes PAID, remains PAID after refresh, and repeated checks/start requests never create another charge.
6. Check rejected/abandoned payment, wrong amount/currency, unsupported method, double clicks, and callback retries before accepting the stories. Production activation requires ABA merchant approval and production credentials; no real money test is performed by automated tests.

Until actual sandbox verification with your merchant account passes, keep Pay Online in review/in progress. Mock provider tests do not prove merchant activation, whitelisting, or a real bank payment.

## Endpoints

- Public menu now returns payment_methods.
- POST /api/v1/public/orders accepts payment_method (COUNTER by default).
- POST /api/v1/payments/orders/:orderToken/checkout returns a QR image, validated ABA Mobile link, transaction ID, and expiry time. Concurrent requests reuse the same cached QR.
- POST /api/v1/payments/orders/:orderToken/verify returns method/status/paid_at.
- POST /api/v1/payments/callback verifies X-PayWay-HMAC-SHA512 then checks with ABA.

The secret order token authorizes guest payment operations. Rate limiting applies. Payment state is separate from kitchen order status. Existing sales reports count non-cancelled orders, not verified payment revenue; that prior reporting rule is unchanged.

## Official reference

- https://developer.payway.com.kh/purchase-14530820e0
- https://developer.payway.com.kh/check-transaction-14530826e0
- https://developer.payway.com.kh/ecommerce-checkout-3158159f0


## Personal QR demo removed

Only counter payment and ABA PayWay remain supported. The personal QR image, delivery endpoint, manual confirmation endpoint, and related UI have been removed. Earlier database migrations are retained as history; old orders and confirmation records are not rewritten or deleted. New orders cannot select the retired method. Bank verification is still required before an ABA order is marked paid.
