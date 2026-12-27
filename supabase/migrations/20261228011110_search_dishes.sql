-- search_dishes: "who serves pho", one row per place, matched on whole words.
--
-- search_menu_items (20260317000001) matches ILIKE '%pho%', so a search for pho
-- also returned Phony Negroni, Chophouse Ribeye and Euphonium, and it does not
-- say when the menu was captured, so a price from last year looked current. It
-- stays as it is: this is a new function beside it.
--
-- WHAT COMES BACK. One row per restaurant with a current menu that has the
-- words: the best-matching item (name, then section, then description, then
-- lowest price), how many items on that menu match, and when the menu was
-- captured. restaurant_data is the list projection get_rotated_restaurants
-- returns (20261017000059), so a card or an hours line can be drawn from it.
-- Without ai_writeup, several paragraphs a row that no dish list prints: a
-- search for chicken can return 200 rows to a phone.
--
-- WHOLE WORDS, STEMMED. plainto_tsquery over each field on its own: 'tacos'
-- finds "Fish Taco", 'pho' does not find "Phony", and every word has to be in
-- the same field. A search made only of stop words ("the") is an empty query
-- and returns nothing.
--
-- NO PRICE PAST 180 DAYS, the rule src/lib/menuAge.ts applies on the restaurant
-- page. That code counts whole days and retires a menu at more than 180 of
-- them, which is 181 days here.
--
-- Merged, permanently closed and temporarily closed places are left out.
-- SECURITY INVOKER: both menu tables and restaurants are publicly readable.
--
-- Three indexes, one per matched field: with only item_name indexed the OR over
-- the other two would still read every menu item.
--
-- Checked on a local Postgres 16, 2026-12-27: 'pho' returns the places with
-- "Pho tai" and "Pho ga" (one row each, match_count 2) and none of
-- Phony Negroni, Chophouse Ribeye, Euphonium; 'tacos' returns "Fish Taco";
-- 'the' and '' return no rows; merged, CLOSED_PERMANENTLY and
-- CLOSED_TEMPORARILY places are absent; a menu captured 182 days ago has a null
-- price and its date; p_limit 0 returns 1 row and 9999 at most 200.

CREATE INDEX IF NOT EXISTS idx_menu_items_name_fts
  ON public.restaurant_menu_items USING gin (to_tsvector('english'::regconfig, item_name));
CREATE INDEX IF NOT EXISTS idx_menu_items_section_fts
  ON public.restaurant_menu_items USING gin (to_tsvector('english'::regconfig, section_name));
CREATE INDEX IF NOT EXISTS idx_menu_items_description_fts
  ON public.restaurant_menu_items USING gin (to_tsvector('english'::regconfig, coalesce(item_description, '')));

CREATE OR REPLACE FUNCTION public.search_dishes(
  p_query text,
  p_limit integer DEFAULT 200
)
RETURNS TABLE (
  restaurant_id uuid,
  restaurant_data jsonb,
  item_name text,
  section_name text,
  price text,
  captured_at timestamptz,
  match_count bigint
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
  WITH q AS (
    SELECT plainto_tsquery('english'::regconfig, left(p_query, 200)) AS tsq
  ),
  hits AS (
    SELECT
      mi.id AS item_id,
      rm.restaurant_id,
      mi.item_name,
      mi.section_name,
      mi.price,
      mi.price_numeric,
      rm.captured_at,
      CASE
        WHEN to_tsvector('english'::regconfig, mi.item_name) @@ q.tsq THEN 0
        WHEN to_tsvector('english'::regconfig, mi.section_name) @@ q.tsq THEN 1
        ELSE 2
      END AS field_rank
    FROM q
    JOIN public.restaurant_menu_items mi
      ON to_tsvector('english'::regconfig, mi.item_name) @@ q.tsq
      OR to_tsvector('english'::regconfig, mi.section_name) @@ q.tsq
      OR to_tsvector('english'::regconfig, coalesce(mi.item_description, '')) @@ q.tsq
    JOIN public.restaurant_menus rm ON rm.id = mi.menu_id AND rm.is_current
    WHERE numnode(q.tsq) > 0
  ),
  best AS (
    SELECT DISTINCT ON (h.restaurant_id)
      h.*,
      count(*) OVER (PARTITION BY h.restaurant_id) AS match_count
    FROM hits h
    ORDER BY h.restaurant_id, h.field_rank, h.price_numeric ASC NULLS LAST, h.item_name, h.item_id
  )
  SELECT
    b.restaurant_id,
    -- The deny-list of get_rotated_restaurants (20261017000059), and ai_writeup.
    (to_jsonb(r)
      - 'seo_title' - 'seo_description' - 'seo_keywords' - 'seo_h1'
      - 'geo_summary' - 'geo_key_facts' - 'geo_faq'
      - 'search_vector' - 'geom' - 'writeup_prompt_used'
      - 'ai_writeup'
    ) AS restaurant_data,
    b.item_name,
    b.section_name,
    CASE WHEN b.captured_at > now() - interval '181 days' THEN b.price END AS price,
    b.captured_at,
    b.match_count
  FROM best b
  JOIN public.restaurants r ON r.id = b.restaurant_id
  WHERE r.is_merged IS NOT TRUE
    AND coalesce(lower(r.status), '') NOT IN ('closed', 'permanently_closed', 'closed_permanently')
    AND coalesce(upper(r.business_status), '') NOT IN ('CLOSED_PERMANENTLY', 'CLOSED_TEMPORARILY')
  ORDER BY b.field_rank, r.popularity_score DESC NULLS LAST, b.restaurant_id
  LIMIT least(greatest(coalesce(p_limit, 200), 1), 200);
$$;

REVOKE ALL ON FUNCTION public.search_dishes(text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.search_dishes(text, integer) TO anon, authenticated, service_role;

COMMENT ON FUNCTION public.search_dishes(text, integer) IS
  'One row per restaurant whose current menu has every word of p_query in an '
  'item name, section or description (English stemming, whole words). price is '
  'null when the menu was captured over 180 days ago. At most p_limit (1-200).';
