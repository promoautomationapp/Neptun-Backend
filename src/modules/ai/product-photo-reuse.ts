import { z } from "zod";
import type { Database } from "../../database/database";
import { CUTOUT_VALIDATION_VERSION } from "./domain/cutout-validation";
import { hasEnclosedProductInterior } from "./domain/image-preparation";

export const photoLookupSchema = z.object({
  items: z.array(z.object({
    code: z.string().trim().min(1).max(160),
    brand: z.string().trim().max(160).default(""),
    name: z.string().trim().max(600),
  })).min(1).max(200),
});
export type PhotoLookupItem = z.infer<typeof photoLookupSchema>["items"][number];

interface SavedPhoto {
  code: string;
  image: string;
  original: string | null;
  manual: boolean;
  prepared: boolean;
}

// Campaign products provide the SKU for older cutouts whose AI requests only
// recorded the source image. Use one organization-scoped query for the sheet.
// Do not map an individual color to a different SKU or a bundle's hero photo.
export async function savedProductPhotos(
  db: Pick<Database, "query">, org: string, items: PhotoLookupItem[],
) {
  const keys = items.map(item => ({
    code: item.code.toUpperCase(), brand: item.brand.toUpperCase(),
    cabinet: hasEnclosedProductInterior(item),
  }));
  return db.query<SavedPhoto>(
    `WITH wanted AS (
      SELECT DISTINCT * FROM jsonb_to_recordset($2::jsonb) AS w(code text, brand text, cabinet boolean)
    ), members AS (
      SELECT w.code, w.cabinet, p, c.updated_at AS saved_at
      FROM campaign_products cp
      JOIN campaigns c ON c.organization_id=cp.organization_id AND c.id=cp.campaign_id AND c.deleted_at IS NULL
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(cp.snapshot->'bundleProducts')='array'
          AND cp.snapshot->'bundleProducts'<>'[]'::jsonb THEN cp.snapshot->'bundleProducts'
          ELSE jsonb_build_array(cp.snapshot) END) AS m(p)
      JOIN wanted w ON w.code=upper(btrim(p->>'code'))
        AND (w.brand='' OR coalesce(btrim(p->>'brand'),'')='' OR w.brand=upper(btrim(p->>'brand')))
      WHERE cp.organization_id=$1
    ), photos AS (
      -- An explicit choice wins even if the selected asset is older than another upload.
      -- Hiding a layer or using a one-off scene does not remove the stored choice.
      SELECT code, cabinet, p#>>'{brochurePhotoDefault,image}' AS image,
        true AS manual, false AS source_only, saved_at,
        p#>>'{brochurePhotoDefault,chosenAt}' AS chosen_at
      FROM members WHERE p#>>'{brochurePhotoDefault,chosenAt}' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z$'
      UNION ALL
      SELECT code, cabinet, p->>'image' AS image,
        (p->>'brochureImageManual'='true' OR p->>'skipAiCutout'='true'
          OR (p->>'aiReviewedImageSource'=p->>'image' AND p->>'aiCutoutValidated' IS DISTINCT FROM 'true')) IS TRUE AS manual,
        false AS source_only,
        saved_at, NULL::text AS chosen_at
      FROM members WHERE p->>'brochurePhotoLocalOnly' IS DISTINCT FROM 'true'
        AND p->>'showImage' IS DISTINCT FROM 'false'
        AND p->>'aiCutoutValidated' IS DISTINCT FROM 'false'
        AND (p->>'brochureImageManual'='true' OR p->>'skipAiCutout'='true'
          OR p->>'aiReviewedImageSource'=p->>'image' OR p->>'aiCutoutValidated'='true')
      UNION ALL
      SELECT w.code, w.cabinet, '/api/assets/'||r.output_asset_id::text, false, r.operation='product_image_search', r.completed_at, NULL::text
      FROM ai_results r JOIN wanted w ON upper(btrim(r.params_json->>'code'))=w.code
        AND (w.brand='' OR coalesce(btrim(r.params_json->>'brand'),'')='' OR w.brand=upper(btrim(r.params_json->>'brand')))
      WHERE r.organization_id=$1 AND r.status='completed'
        AND (r.operation='cutout' OR (r.operation='product_image_search' AND r.output_json @> '{"found":true}'::jsonb))
    )
    SELECT DISTINCT ON (p.code) p.code, p.image, p.manual, r.id IS NOT NULL AS prepared,
      CASE WHEN original.id IS NOT NULL THEN '/api/assets/'||original.id::text END AS original
    FROM photos p
    JOIN assets a ON a.organization_id=$1 AND '/api/assets/'||a.id::text=p.image
      AND a.deleted_at IS NULL AND a.mime_type IN ('image/png','image/jpeg','image/webp','image/avif')
      AND a.metadata->>'cutoutRejected' IS DISTINCT FROM 'true'
      AND a.metadata->>'cutoutRemoved' IS DISTINCT FROM 'true'
      AND a.metadata->>'cutoutInvalidated' IS DISTINCT FROM 'true'
    LEFT JOIN ai_results r ON r.organization_id=$1 AND r.output_asset_id=a.id
      AND r.operation='cutout' AND r.status='completed'
      AND r.output_json @> jsonb_build_object('cutoutValidated',true,'cutoutValidationVersion',$3::int,
        'annotationCleanup',true,'annotationHandling','editable-overlays')
      AND r.output_json->>'cutoutRejected' IS DISTINCT FROM 'true'
      AND (NOT p.cabinet OR r.output_json->>'preservedInterior'='true')
    LEFT JOIN assets original ON original.organization_id=$1 AND original.deleted_at IS NULL
      AND '/api/assets/'||original.id::text=r.params_json->>'image'
    WHERE p.source_only OR r.id IS NOT NULL OR (p.manual AND NOT EXISTS (
      SELECT 1 FROM ai_results stale WHERE stale.organization_id=$1 AND stale.operation='cutout' AND stale.output_asset_id=a.id
    ))
    ORDER BY p.code,p.chosen_at DESC NULLS LAST,p.manual DESC,(r.id IS NOT NULL) DESC,a.created_at DESC,p.saved_at DESC NULLS LAST,a.id`,
    [org, JSON.stringify(keys), CUTOUT_VALIDATION_VERSION],
  );
}
