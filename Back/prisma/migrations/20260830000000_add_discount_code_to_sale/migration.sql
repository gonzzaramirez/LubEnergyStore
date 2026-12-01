-- Add discount_code to sales table for tracking discount coupons applied to manual sales
ALTER TABLE "sales" ADD COLUMN "discount_code" VARCHAR(50);