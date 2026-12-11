-- Add historical purchase tracking: old invoices recorded without affecting stock
ALTER TABLE "purchase_orders" ADD COLUMN "is_historical" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "purchase_orders" ADD COLUMN "invoice_number" VARCHAR(30);
ALTER TABLE "purchase_orders" ADD COLUMN "invoice_date" TIMESTAMP(3);
