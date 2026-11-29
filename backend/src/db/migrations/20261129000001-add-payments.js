'use strict';
module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.query(`ALTER TABLE orders
      ADD payment_method ENUM('COUNTER','ABA_KHQR','MANUAL_KHQR') NOT NULL DEFAULT 'COUNTER',
      ADD payment_status ENUM('UNPAID','PAID') NOT NULL DEFAULT 'UNPAID',
      ADD payment_transaction_id VARCHAR(20) NULL,
      ADD payment_started_at DATETIME NULL,
      ADD paid_at DATETIME NULL,
      ADD payment_bank_reference VARCHAR(100) NULL,
      ADD payment_confirmed_by INT UNSIGNED NULL,
      ADD UNIQUE KEY uq_payment_bank_reference (payment_bank_reference),
      ADD UNIQUE KEY uq_order_payment_transaction (payment_transaction_id)`);
  },
  async down(queryInterface) {
    await queryInterface.sequelize.query(`ALTER TABLE orders
      DROP INDEX uq_order_payment_transaction, DROP INDEX uq_payment_bank_reference,
      DROP COLUMN payment_bank_reference, DROP COLUMN payment_confirmed_by,
      DROP COLUMN payment_method, DROP COLUMN payment_status,
      DROP COLUMN payment_transaction_id, DROP COLUMN payment_started_at, DROP COLUMN paid_at`);
  },
};
