-- Prevent an out-of-date device from restoring prayer logs erased during the reset.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.prayer_logs'::regclass
      AND conname = 'prayer_logs_tracking_start_date_check'
  ) THEN
    ALTER TABLE public.prayer_logs
      ADD CONSTRAINT prayer_logs_tracking_start_date_check
      CHECK (prayer_date >= DATE '2026-12-06') NOT VALID;
  END IF;
END
$$;

ALTER TABLE public.prayer_logs
  VALIDATE CONSTRAINT prayer_logs_tracking_start_date_check;
