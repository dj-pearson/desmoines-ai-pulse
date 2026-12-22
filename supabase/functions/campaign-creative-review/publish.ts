/**
 * Artwork for an auto-approved creative (LEAP-001).
 *
 * An upload waits in the private ad-creatives-review bucket with image_url
 * null. The admin's Approve button copies it to the public bucket and stores
 * the URL (src/lib/adCreativeStorage.ts); auto-approval only set is_approved,
 * so the ad ran with no artwork. This is the same copy, on the service role.
 */
const REVIEW_BUCKET = 'ad-creatives-review';
const PUBLIC_BUCKET = 'ad-creatives';

// deno-lint-ignore no-explicit-any
type Supa = any;

/**
 * The upload that still has to be published, or null when image_url already
 * shows it. Both buckets use one path, so a public URL that doesn't end in
 * review_path is the artwork a newer upload is replacing.
 */
export function unpublishedPath(creative: Record<string, unknown>): string | null {
  const path = (creative.review_path as string | null) || null;
  const publicUrl = (creative.image_url as string | null) ?? '';
  return path && !publicUrl.endsWith(`/${encodeURI(path)}`) ? path : null;
}

/** Copy the reviewed file to the public bucket. Throws, so the caller never approves an ad it could not publish. */
export async function publishReviewCopy(supabase: Supa, path: string): Promise<string> {
  const { data: file, error: readError } = await supabase.storage.from(REVIEW_BUCKET).download(path);
  if (readError || !file) throw new Error(`could not read the upload: ${readError?.message ?? 'no file'}`);

  const { data, error } = await supabase.storage
    .from(PUBLIC_BUCKET)
    .upload(path, file, { cacheControl: '3600', upsert: true, contentType: file.type });
  if (error || !data) throw new Error(`could not publish the image: ${error?.message ?? 'no path'}`);

  return supabase.storage.from(PUBLIC_BUCKET).getPublicUrl(path).data.publicUrl;
}

/** Best effort: a leftover private copy is untidy, not a leak. */
export async function discardReviewCopy(supabase: Supa, path: string): Promise<void> {
  const { error } = await supabase.storage.from(REVIEW_BUCKET).remove([path]);
  if (error) console.warn('[campaign-creative-review] review copy not removed:', error.message);
}
