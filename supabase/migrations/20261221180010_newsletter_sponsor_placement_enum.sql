-- LEAP-001: the weekly digest's presenting-sponsor slot, as a placement.
--
-- Own file on purpose: a value added by ALTER TYPE ... ADD VALUE cannot be used
-- in the transaction that adds it, and 20261221180011 defines functions over it.
--
-- BACKWARD COMPATIBILITY: a new enum value only. The iOS and Android apps send
-- placement_type (top_banner, featured_spot, below_fold) to get_active_ads and
-- never receive one back, and neither reads campaigns or campaign_placements,
-- so no shipped binary can meet the new value.
ALTER TYPE public.placement_type ADD VALUE IF NOT EXISTS 'newsletter_sponsor';
