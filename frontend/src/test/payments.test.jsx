import { render, screen, fireEvent } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import OrderPayment from '../components/OrderPayment';

const state = vi.hoisted(() => ({
  start: vi.fn(),
  verify: vi.fn(),
}));
vi.mock('../api/apiSlice', () => ({
  useStartPaymentMutation: () => [state.start, { isLoading: false }],
  useVerifyPaymentMutation: () => [state.verify, { isLoading: false }],
}));
const order = {
  order_id: 7,
  order_number: 12,
  total: '3.50',
  status: 'PENDING',
  restaurant: { currency: 'USD' },
  payment: { method: 'ABA_KHQR', status: 'UNPAID' },
};
beforeEach(() => {
  vi.clearAllMocks();
  state.start.mockReset();
  state.verify.mockReset();
});

test('ABA JSON checkout renders the QR and mobile link without leaving SmartOrder', async () => {
  state.start.mockReturnValue({
    unwrap: () =>
      Promise.resolve({
        qr_image: 'data:image/png;base64,iVBORw0KGgo=',
        aba_deeplink: 'abamobilebank://ababank.com?type=payway',
        sandbox: true,
        expires_at: new Date(Date.now() + 60000).toISOString(),
      }),
  });
  render(
    <OrderPayment
      order={{ ...order, payment: { method: 'ABA_KHQR', status: 'UNPAID' } }}
      orderToken="secret-token"
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Pay with ABA / KHQR' }));
  const qr = await screen.findByRole('img', { name: 'ABA payment QR for this order' });
  expect(qr.getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=');
  expect(screen.getByRole('link', { name: 'Open ABA Mobile' }).getAttribute('href')).toMatch(
    /^abamobilebank:/,
  );
  expect(screen.getByText('Sandbox test payment')).toBeInTheDocument();
  expect(screen.getByText(/Awaiting payment/)).toBeInTheDocument();
});
test('only provider confirmation changes the ABA display to paid', async () => {
  state.verify.mockReturnValue({ unwrap: () => Promise.resolve({ status: 'PAID' }) });
  render(
    <OrderPayment
      order={{ ...order, payment: { method: 'ABA_KHQR', status: 'UNPAID' } }}
      orderToken="secret-token"
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Check payment status' }));
  await screen.findByText('Payment confirmed by ABA.');
  expect(screen.queryByRole('button', { name: 'Pay with ABA / KHQR' })).not.toBeInTheDocument();
});

test('counter payment has no QR or manual confirmation', () => {
  render(
    <OrderPayment
      order={{ ...order, payment: { method: 'COUNTER', status: 'UNPAID' } }}
      orderToken="token"
    />,
  );
  expect(screen.getByText('Pay at the counter.')).toBeInTheDocument();
  expect(screen.queryByRole('img')).not.toBeInTheDocument();
});
