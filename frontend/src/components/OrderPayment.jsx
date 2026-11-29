import { formatMoney } from '../utils/format';
import { useEffect, useState } from 'react';
import { useStartPaymentMutation, useVerifyPaymentMutation } from '../api/apiSlice';
import Button from './Button';
import ErrorBox from './ErrorBox';

// Render the provider QR locally. Only backend verification can confirm payment.
export default function OrderPayment({ order, orderToken }) {
  const [startPayment, { isLoading: starting, error: startError }] = useStartPaymentMutation();
  const [verifyPayment, { isLoading: checking, error: checkError }] = useVerifyPaymentMutation();
  const [message, setMessage] = useState('');
  const payment = order.payment;
  const [checkout, setCheckout] = useState(null);
  const [confirmed, setConfirmed] = useState(false);
  const paid = confirmed || payment?.status === 'PAID';

  useEffect(() => {
    if (!checkout || paid || order.status === 'CANCELLED') return;
    let stopped = false;
    let timer;
    let attempts = 0;
    async function poll() {
      if (stopped || attempts++ >= 60 || Date.now() >= Date.parse(checkout.expires_at)) return;
      try {
        const result = await verifyPayment(orderToken).unwrap();
        if (stopped) return;
        if (result.status === 'PAID') {
          setConfirmed(true);
          setMessage('Payment confirmed by ABA.');
          return;
        }
      } catch {
        /* Keep QR visible; allow manual retry on a network failure. */
      }
      if (!stopped) timer = setTimeout(poll, 5000);
    }
    timer = setTimeout(poll, 5000);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [checkout, paid, order.status, orderToken, verifyPayment]);
  if (!payment || payment.method === 'COUNTER')
    return <p className="mt-2 text-sm text-ink-soft">Pay at the counter.</p>;

  if (payment.method !== 'ABA_KHQR') {
    return (
      <p className="mt-2 text-sm text-ink-soft">
        This order used a retired payment option. Contact staff about its payment status.
      </p>
    );
  }

  async function pay() {
    try {
      const result = await startPayment(orderToken).unwrap();
      if (!/^data:image\/png;base64,[A-Za-z0-9+/=\r\n]+$/.test(result.qr_image || '')) {
        throw new Error('ABA did not return a valid QR image.');
      }
      setCheckout(result);
      setMessage('Scan the QR to pay. This page checks ABA for confirmation.');
    } catch (error) {
      setMessage(error?.message || 'Could not open payment. Please try again.');
    }
  }

  async function check() {
    try {
      const result = await verifyPayment(orderToken).unwrap();
      if (result.status === 'PAID') setConfirmed(true);
      setMessage(
        result.status === 'PAID'
          ? 'Payment confirmed by ABA.'
          : 'Payment is not confirmed yet. Check again after completing payment.',
      );
    } catch {
      /* API error is rendered below. */
    }
  }

  return (
    <section className="mt-3 space-y-2" aria-label="Payment">
      <p className="font-semibold">ABA PAY / KHQR · {paid ? 'Paid' : 'Awaiting payment'}</p>
      {!paid && order.status !== 'CANCELLED' && (
        <>
          {checkout && (
            <div className="space-y-3 rounded-lg border border-line bg-white p-4">
              {checkout.sandbox && <p className="font-semibold">Sandbox test payment</p>}
              <img
                src={checkout.qr_image}
                alt="ABA payment QR for this order"
                className="mx-auto aspect-square w-full max-w-xs object-contain"
              />
              <p className="text-center font-bold">
                Order #{order.order_number} · {formatMoney(order.total, order.restaurant.currency)}
              </p>
              {checkout.aba_deeplink?.startsWith('abamobilebank://ababank.com') && (
                <a
                  href={checkout.aba_deeplink}
                  className="block text-center font-semibold text-lagoon-dark underline"
                >
                  Open ABA Mobile
                </a>
              )}
              <p className="text-sm text-ink-soft">
                Keep this page open. Generating the QR does not mark the order paid; ABA must
                confirm payment.
              </p>
            </div>
          )}
          <Button onClick={pay} loading={starting} disabled={checking || !!checkout}>
            Pay with ABA / KHQR
          </Button>
          <Button tone="secondary" onClick={check} loading={checking} disabled={starting}>
            Check payment status
          </Button>
          <p className="text-sm text-ink-soft">
            Payment is verified with ABA automatically while this QR is open. You can also check the
            status manually.
          </p>
        </>
      )}
      <ErrorBox error={startError || checkError} />
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
    </section>
  );
}
