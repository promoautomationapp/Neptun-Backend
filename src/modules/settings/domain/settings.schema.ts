import { z } from "zod";
import defaults from "./defaults.json";

export const DEFAULT_BROCHURE_PRESET_ID = defaults.defaultBrochurePresetId;
const DEFAULT_CAMPAIGN_TYPE_ID = defaults.defaultCampaignTypeId;

export function isEdaysCampaignType(type: { id: string; name: string }) {
  return type.id === "campaign-type-3" || /^e[\s-]*days?$/i.test(type.name);
}

const monthlyCampaignType = defaults.campaignTypes.find(
  (type) => type.id === DEFAULT_CAMPAIGN_TYPE_ID,
)!;
const edaysCampaignType = defaults.campaignTypes.find(isEdaysCampaignType)!;

type Value =
  string | number | boolean | null | Value[] | { [key: string]: Value };
const json: z.ZodType<Value> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(json),
    z.record(z.string(), json),
  ]),
);
const text = z.string().max(20000);
const color = z.union([
  z.literal(""),
  z.string().regex(/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i),
]);
/** Shared optional design colors. An empty value uses the existing automatic styling. */
export const settingsColorSchema = color;
export const brochureReferenceDesignSchema = z.enum([
  "black-friday",
  "black-collection",
  "drilonin-eday",
  "drilonin-shtator",
  "drilonin-gusht",
]);
export const pageAppearanceSchema = z.object({
  textColor: z
    .string()
    .regex(/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i)
    .optional(),
  brandColor: z
    .string()
    .regex(/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i)
    .optional(),
  screenLabelColor: z
    .string()
    .regex(/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i)
    .optional(),
  priceStyle: z.enum(["auto", "current", "card"]).optional(),
});
export const pageAppearancesSchema = z
  .record(
    z.string().regex(/^(?:cover|stores|back|product(?:-\d{1,5})?)$/),
    pageAppearanceSchema,
  )
  .refine((value) => Object.keys(value).length <= 1000);
export const pageDecorationSchema = z.object({
  showHeader: z.boolean().optional(),
  showOnlineLogo: z.boolean().optional(),
  showFooterLogo: z.boolean().optional(),
  showFooterLine: z.boolean().optional(),
  footerLineColor: color.optional(),
  footerLogoColor: color.optional(),
  headerColor: color.optional(),
  headerTextColor: color.optional(),
});
const savingMode = z.enum(["amount", "percentage"]);
const source = z.union([
  z.literal(""),
  z
    .string()
    .regex(
      /^\/brochure-presets\/(?:[a-z0-9-]+\/)*[a-z0-9-]+\.(?:svg|png|webp)$/i,
    ),
  z
    .string()
    .max(2000)
    .regex(
      /^(?:\/api\/assets\/(?:[0-9a-f-]{36}|legacy\/[^?#]+|app\/logo)|https?:\/\/[^\s]+\/api\/assets\/(?:[0-9a-f-]{36}|legacy\/[^?#]+|app\/logo))$/i,
    ),
]);
const gradient = z.object({
  from: z.string().regex(/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i),
  to: z.string().regex(/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i),
  angle: z.number().min(0).max(360),
});
const ribbonColors = gradient.pick({ from: true, to: true });
const background = z
  .object({
    color: color.default(""),
    gradient: gradient.nullable().default(null),
    image: source.default(""),
  })
  .catchall(json);
export const FORMAT_IDS = [
  "neptun1080x1350",
  "square1080",
  "landscape1920x1080",
  "portrait1080x1440",
  "story1080x1920",
  "a4",
  "a3",
  "a5",
  "letter",
  "a4Landscape",
  "a3Landscape",
] as const;
export const customBrochureFormatSchema = z
  .object({
    id: z.string().regex(/^custom-[a-z0-9-]{1,90}$/),
    name: z.string().trim().min(1).max(120),
    width: z.number().int().min(64).max(8192),
    height: z.number().int().min(64).max(8192),
    visible: z.boolean().default(true),
  })
  .refine((item) => item.width * item.height <= 40_000_000, {
    path: ["width"],
    message: "Custom dimensions must be 40 megapixels or smaller.",
  });
/** Editable product artwork defaults, snapshotted into each new brochure. */
export const productDesignSchema = z.object({
  photo: z
    .object({
      mode: z.enum(["automatic", "custom"]).default("automatic"),
      x: z.number().min(0).max(100).default(50),
      y: z.number().min(0).max(100).default(50),
      scale: z.number().min(0.2).max(2.5).default(1),
      automaticTvSizing: z.boolean().default(true),
    })
    .prefault({}),
  details: z
    .object({
      placement: z
        .enum(["automatic", "left", "right", "bottom"])
        .default("automatic"),
      fill: z.enum(["automatic", "filled", "outline"]).default("automatic"),
    })
    .prefault({}),
  typography: z
    .object({
      font: z
        .enum(["automatic", "SkolaSans", "TSTAR", "Arial"])
        .default("automatic"),
      nameScale: z.number().min(0.7).max(1.5).default(1),
      codeScale: z.number().min(0.7).max(1.5).default(1),
      detailScale: z.number().min(0.7).max(1.5).default(1),
    })
    .prefault({}),
  priceScale: z.number().min(0.6).max(1.5).default(1),
  savingsScale: z.number().min(0.6).max(1.5).default(1),
  divider: z
    .object({
      visible: z.boolean().default(true),
      thickness: z.number().min(0.5).max(8).nullable().default(null),
      color: color.default(""),
      lightColor: color.default(""),
      gap: z.number().min(0).max(30).default(2),
    })
    .prefault({}),
  grid: z
    .object({
      mode: z.enum(["automatic", "custom"]).default("automatic"),
      horizontal: z.number().min(0).max(12).default(3.1),
      vertical: z.number().min(0).max(12).default(3.2),
      content: z.number().min(0).max(8).default(1),
    })
    .prefault({}),
});
export type ProductDesignDefaults = z.infer<typeof productDesignSchema>;
export const brochureDefaultsSchema = z
  .object({
    format: z
      .union([z.enum(FORMAT_IDS), z.string().regex(/^custom-[a-z0-9-]{1,90}$/)])
      .default("neptun1080x1350"),
    automaticProductLayout: z.boolean().default(true),
    brochureVisualStyle: z.enum(["current", "october"]).optional(),
    brochureReferenceDesign: brochureReferenceDesignSchema.optional(),
    brandLogoMode: z.enum(["auto", "white", "dark", "original"]).optional(),
    brandLogoColor: color.optional(),
    pageDecorationDefaults: pageDecorationSchema.optional(),
    layout: z
      .enum([
        "feature3",
        "tv8",
        "balanced8",
        "grid6portrait",
        "grid6",
        "grid9",
        "banner10",
        "grid12",
        "classic8",
        "duo4",
        "pair2",
      ])
      .default("feature3"),
    coverTemplate: z
      .enum(["photo", "blueRibbon", "blueClean", "redBlue"])
      .default("blueClean"),
    coverProductLayout: z.enum(["pair", "hero", "row"]).default("hero"),
    coverLogoStyle: z
      .enum(["original", "framed", "custom"])
      .default("original"),
    coverLogoSource: source.default(defaults.brochure.coverLogoSource),
    neptunLogoOption: z.enum(["classic", "framed"]).default("classic"),
    priceLogo: z.enum(["symbol", "wordmark", "custom"]).default("symbol"),
    customPriceLogo: source.default(""),
    pricePalette: z
      .object({
        red: z.string().regex(/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i),
        blue: z.string().regex(/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i),
        blueBand: z.string().regex(/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i),
        saving: z.string().regex(/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i),
      })
      .prefault(defaults.brochure.pricePalette),
    installments: z.number().int().min(1).max(60).default(12),
    paymentText: text.default(""),
    footerStyle: z.enum(["bar", "reference"]).default("reference"),
    showCoverFooter: z.boolean().optional(),
    showCoverLogo: z.boolean().default(true),
    showCoverBand: z.boolean().default(false),
    coverBandVariant: z.enum(["uuu", "hajde", "online"]).optional(),
    coverRibbonColors: ribbonColors.optional(),
    showCoverHeadline: z.boolean().default(false),
    showCoverMessage: z.boolean().default(false),
    showCoverGradient: z.boolean().default(false),
    coverMessageColor: color.default("#ffffff"),
    coverHeadlineColor: color.default("#ffffff"),
    coverTypeColor: color.default("#ffffff"),
    coverFooterColor: color.default("#ffffff"),
    productBackground: background.prefault(defaults.brochure.productBackground),
    coverBackground: background.prefault(defaults.brochure.coverBackground),
    storesBackground: background.prefault(defaults.brochure.storesBackground),
    storesDisplay: z.enum(["page", "footer", "none"]).default("page"),
    showOnlineStore: z.boolean().default(true),
    storesHiddenElements: z.array(z.string().max(100)).max(100).default([]),
    storeFooterHiddenElements: z
      .array(z.string().max(100))
      .max(100)
      .default([]),
    storeFields: z
      .object({
        city: z.boolean().default(true),
        name: z.boolean().default(true),
        address: z.boolean().default(true),
        phone: z.boolean().default(true),
        icon: z.boolean().default(true),
      })
      .prefault({}),
    contactVisibility: z.record(z.string().max(100), z.boolean()).default({}),
    showInteriorFooter: z.boolean().default(false),
    showFooterPageNumber: z.boolean().default(false),
  })
  .catchall(json)
  .superRefine((value, ctx) => {
    if (value.coverLogoStyle === "custom" && !value.coverLogoSource)
      ctx.addIssue({
        code: "custom",
        path: ["coverLogoSource"],
        message: "Choose the default cover logo.",
      });
    if (value.priceLogo === "custom" && !value.customPriceLogo)
      ctx.addIssue({
        code: "custom",
        path: ["customPriceLogo"],
        message: "Choose the default price logo.",
      });
  });
/** Only presentation fields belong to a reusable brochure design. */
export const BROCHURE_DESIGN_KEYS = [
  "brochureVisualStyle",
  "brochureReferenceDesign",
  "brochureFormat",
  "brochureFormatSnapshot",
  "layout",
  "autoProductLayout",
  "coverTemplate",
  "coverProductLayout",
  "coverProductLayoutManual",
  "coverLogoStyle",
  "coverLogoSource",
  "neptunLogoOption",
  "priceLogo",
  "customPriceLogo",
  "offerStyle",
  "savingMode",
  "pricePalette",
  "installments",
  "paymentText",
  "brochureFooter",
  "showCoverLogo",
  "showCoverBand",
  "coverBandVariant",
  "coverRibbonColors",
  "showCoverHeadline",
  "showCoverMessage",
  "showCoverGradient",
  "coverHeadline",
  "coverBrandTagline",
  "tagline",
  "coverMessageColor",
  "coverHeadlineColor",
  "coverTypeColor",
  "coverFooterColor",
  "coverBackgroundColor",
  "coverBackgroundGradient",
  "coverBackgroundImage",
  "coverImage",
  "productBackgroundColor",
  "productBackgroundGradient",
  "productBackgroundImage",
  "storesBackgroundColor",
  "storesBackgroundGradient",
  "storesBackgroundImage",
  "backBackgroundColor",
  "backBackgroundGradient",
  "backBackgroundImage",
  "includeBackCover",
  "includeStoresPage",
  "includeStoresFooter",
  "storesDisplayVersion",
  "showOnlineStore",
  "showInteriorFooter",
  "showFooterPageNumber",
  "storesSnapshot",
  "selectedStoreIndexes",
  "storeOrder",
  "storeFields",
  "contactVisibility",
  "storesHiddenElements",
  "storeFooterHiddenElements",
  "compactStoresFooterHeight",
  "automaticSavings",
  "categoryPathSavingModes",
  "categorySavingModes",
  "logoRules",
  "logoRuleDefaults",
  "brandAssets",
  "brandLogos",
  "brandLogoMode",
  "brandLogoColor",
  "pageAppearances",
  "iconDefaults",
  "productDesign",
  "pageDecorationDefaults",
  "coverOverlayGradient",
  "coverGradientRegion",
  "coverHeadlinePosition",
  "coverHeadlineStyle",
  "pageArtworks",
  "coverElementPlacements",
  "storesElementPlacements",
  "storesHeadingFontSize",
  "storesHeadingTextColor",
  "storesHeadingRibbonColor",
  "storeFooterElementPlacements",
  "coverTextColorOverrides",
] as const;
const priceStyle = z.preprocess(
  (value) =>
    value === "minimal" ? "current" : value === "compact" ? "card" : value,
  z.enum(["current", "card"]),
);
export const brochurePresetSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,99}$/),
  name: z.string().trim().min(1).max(120),
  design: z
    .object({
      brochureVisualStyle: z.enum(["current", "october"]).optional(),
      brochureReferenceDesign: brochureReferenceDesignSchema.optional(),
      brandLogoMode: z.enum(["auto", "white", "dark", "original"]).optional(),
      brandLogoColor: color.optional(),
      pageAppearances: pageAppearancesSchema.optional(),
      includeBackCover: z.boolean().optional(),
      coverBrandTagline: z.string().max(500).optional(),
      offerStyle: priceStyle.optional(),
      pageDecorationDefaults: pageDecorationSchema.optional(),
      productDesign: productDesignSchema.optional(),
      productBackgroundColor: color.optional(),
      coverBackgroundColor: color.optional(),
      storesBackgroundColor: color.optional(),
      backBackgroundColor: color.optional(),
      coverBackgroundGradient: gradient.nullable().optional(),
      coverRibbonColors: ribbonColors.optional(),
      productBackgroundGradient: gradient.nullable().optional(),
      storesBackgroundGradient: gradient.nullable().optional(),
      backBackgroundGradient: gradient.nullable().optional(),
      coverBackgroundImage: source.optional(),
      productBackgroundImage: source.optional(),
      storesBackgroundImage: source.optional(),
      backBackgroundImage: source.optional(),
      coverImage: source.optional(),
      installments: z.number().int().min(1).max(60).optional(),
      storesSnapshot: z
        .object({
          stores: z
            .array(
              z.object({
                id: z.string().max(100).optional(),
                city: text.default(""),
                name: text.default(""),
                address: text.default(""),
                phone: text.default(""),
                visible: z.boolean().default(true),
              }),
            )
            .max(200),
          contact: z.record(z.string().max(100), text),
        })
        .strict()
        .optional(),
      selectedStoreIndexes: z
        .array(z.number().int().min(0).max(199))
        .max(200)
        .optional(),
      storeOrder: z.array(z.number().int().min(0).max(199)).max(200).optional(),
    })
    .catchall(json)
    .superRefine((design, ctx) => {
      for (const key of Object.keys(design))
        if (!(BROCHURE_DESIGN_KEYS as readonly string[]).includes(key))
          ctx.addIssue({
            code: "custom",
            path: [key],
            message: "Presets contain design choices only.",
          });
    }),
});
export const workspaceSettingsSchema = z
  .object({
    schemaVersion: z.literal(1).default(1),
    customFormats: z.array(customBrochureFormatSchema).max(100).default([]),
    brochurePresets: z.array(brochurePresetSchema).max(100).default([]),
    defaultBrochurePresetId: z
      .string()
      .max(100)
      .default(DEFAULT_BROCHURE_PRESET_ID),
    defaultBrochurePresetVersion: z.literal(1).optional(),
    stores: z
      .array(
        z
          .object({
            id: z.string().max(100).optional(),
            city: text.default(""),
            name: text.default(""),
            address: text.default(""),
            phone: text.default(""),
            visible: z.boolean().default(true),
          })
          .catchall(json),
      )
      .max(200)
      .prefault(defaults.stores),
    contact: z.record(z.string().max(100), text).prefault(defaults.contact),
    offerStyle: priceStyle.default("current"),
    savingMode: savingMode.default("amount"),
    brochure: brochureDefaultsSchema.prefault({}),
    productDesign: productDesignSchema.prefault({}),
    hiddenBuiltinLogos: z.array(z.string().max(100)).max(100).default([]),
    logoRules: z
      .array(
        z
          .object({
            id: z.string().min(1).max(100),
            target: z
              .enum(["cover", "pages", "stores", "footer", "both"])
              .default("both"),
            background: z.enum(["light", "dark", "color"]).default("dark"),
            color: color.default(""),
            image: source.refine(
              Boolean,
              "Choose a logo for the background rule.",
            ),
            enabled: z.boolean().default(true),
          })
          .superRefine((rule, ctx) => {
            if (
              rule.background === "color" &&
              !/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(rule.color)
            )
              ctx.addIssue({
                code: "custom",
                path: ["color"],
                message: "Choose the background color for this logo.",
              });
          }),
      )
      .max(50)
      .default([]),
    logoLibrary: z
      .array(
        z.object({
          id: z.string().min(1).max(100),
          name: z.string().trim().min(1).max(200),
          url: source.refine(Boolean, "Choose an image."),
        }),
      )
      .max(300)
      .default([]),
    brandAssets: z.record(z.string().max(100), source).default({}),
    brandLogos: z.record(z.string().max(100), source).default({}),
    iconDefaults: z
      .record(
        z.string().max(100),
        z.object({
          image: source.default(""),
          visible: z.boolean().default(true),
        }),
      )
      .default({}),
    automaticSavings: z
      .object({
        enabled: z.boolean().default(true),
        amountThreshold: z.number().min(0).max(100000).default(30),
        basis: z
          .enum(["offer-price", "savings-amount"])
          .default("savings-amount"),
      })
      .prefault({ basis: "offer-price" }),
    categoryPathSavingModes: z
      .record(z.string().max(1600), savingMode)
      .default({}),
    categorySavingModes: z
      .record(
        z.string().max(200),
        z.object({
          mode: savingMode.optional(),
          subcategories: z.record(z.string().max(200), savingMode).optional(),
        }),
      )
      .default({}),
    campaignTypes: z
      .array(
        z.object({
          id: z.string().min(1).max(100),
          name: z.string().trim().min(1).max(120),
          tagline: text.default(""),
          logo: source.optional(),
          visible: z.boolean().default(true),
        }),
      )
      .max(200)
      .prefault(defaults.campaignTypes),
    defaultCampaignTypeId: z.string().max(100).default(DEFAULT_CAMPAIGN_TYPE_ID),
    campaignTypeDefaultsVersion: z.literal(1).optional(),
  })
  .catchall(json)
  .transform((settings) => {
    if (settings.campaignTypeDefaultsVersion === 1) return settings;
    settings.campaignTypeDefaultsVersion = 1;
    const types = settings.campaignTypes;
    if (!types.length && !settings.defaultCampaignTypeId) return settings;

    let monthly = types.find(
      (type) =>
        type.id === DEFAULT_CAMPAIGN_TYPE_ID ||
        /^(monthly|mujore|broshura mujore)$/i.test(type.name),
    );
    if (!monthly && types.length < 200) {
      monthly = { ...monthlyCampaignType };
      types.unshift(monthly);
    }
    if (types.length < 200 && !types.some(isEdaysCampaignType))
      types.push({ ...edaysCampaignType });

    if (
      settings.defaultCampaignTypeId === DEFAULT_CAMPAIGN_TYPE_ID ||
      (settings.defaultCampaignTypeId === "campaign-type-1" && monthly?.visible)
    )
      settings.defaultCampaignTypeId =
        (monthly?.visible ? monthly : types.find((type) => type.visible))?.id ??
        "";
    return settings;
  })
  .superRefine((value, ctx) => {
    for (const key of [
      "stores",
      "campaignTypes",
      "logoLibrary",
      "customFormats",
      "brochurePresets",
    ] as const) {
      const ids = value[key]
        .map((item) => item.id)
        .filter((id) => id !== undefined);
      if (new Set(ids).size !== ids.length)
        ctx.addIssue({
          code: "custom",
          path: [key],
          message: "Every item must have a unique ID.",
        });
    }
    if (
      ![
        "neptun-current",
        "neptun-october",
        "neptun-uuu-gray",
        "neptun-gradient-all",
        "neptun-online",
        "neptun-broshura-online",
        "neptun-broshuramujore-shtator",
        "neptun-broshura-bg-gusht",
      ].includes(value.defaultBrochurePresetId) &&
      !value.brochurePresets.some(
        (preset) => preset.id === value.defaultBrochurePresetId,
      )
    )
      ctx.addIssue({
        code: "custom",
        path: ["defaultBrochurePresetId"],
        message: "Choose an available brochure preset.",
      });
    if (
      value.brochure.format.startsWith("custom-") &&
      !value.customFormats.some(
        (item) => item.id === value.brochure.format && item.visible,
      )
    )
      ctx.addIssue({
        code: "custom",
        path: ["brochure", "format"],
        message: "Choose a visible custom format or a built-in format.",
      });
    const formatNames = value.customFormats.map((item) =>
      item.name.toLocaleLowerCase(),
    );
    if (new Set(formatNames).size !== formatNames.length)
      ctx.addIssue({
        code: "custom",
        path: ["customFormats"],
        message: "Custom format names must be unique.",
      });
    const names = value.campaignTypes.map((item) =>
      item.name.toLocaleLowerCase(),
    );
    if (new Set(names).size !== names.length)
      ctx.addIssue({
        code: "custom",
        path: ["campaignTypes"],
        message: "Campaign type names must be unique.",
      });
    if (
      value.defaultCampaignTypeId &&
      !value.campaignTypes.some(
        (item) => item.id === value.defaultCampaignTypeId && item.visible,
      )
    )
      ctx.addIssue({
        code: "custom",
        path: ["defaultCampaignTypeId"],
        message: "Choose a visible default campaign type, or leave it empty.",
      });
  })
  .transform((settings) => {
    // Workspaces stored the former factory default without a version. Record
    // the upgrade so staff can select that preset explicitly in Settings.
    if (
      settings.defaultBrochurePresetVersion === undefined &&
      settings.defaultBrochurePresetId === "neptun-current"
    )
      settings.defaultBrochurePresetId = DEFAULT_BROCHURE_PRESET_ID;
    settings.defaultBrochurePresetVersion = 1;
    return settings;
  });
export type LogoRule = z.infer<
  typeof workspaceSettingsSchema
>["logoRules"][number];
export type WorkspaceSettings = z.infer<typeof workspaceSettingsSchema>;
export type BrochureDefaults = z.infer<typeof brochureDefaultsSchema>;
export type LogoAsset = WorkspaceSettings["logoLibrary"][number];
export type CampaignType = WorkspaceSettings["campaignTypes"][number];
export type IconDefault = WorkspaceSettings["iconDefaults"][string];
export function resolveSettings(value: unknown): WorkspaceSettings {
  const settings = workspaceSettingsSchema.parse(value ?? {});
  settings.stores.forEach((store, index) => {
    store.id ??= `store-${index + 1}`;
  });
  return settings;
}
