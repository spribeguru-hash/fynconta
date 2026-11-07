ALTER TABLE fynconta.chart_accounts
    ADD COLUMN IF NOT EXISTS category_code TEXT,
    ADD COLUMN IF NOT EXISTS nature VARCHAR(2) CHECK (nature IN ('DB','CR')),
    ADD COLUMN IF NOT EXISTS treasury VARCHAR(2) CHECK (treasury IN ('C','P')),
    ADD COLUMN IF NOT EXISTS tax_flag BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS retention_certificate TEXT;
