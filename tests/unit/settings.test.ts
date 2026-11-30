import {
  resolveSettings,
  isEdaysCampaignType,
  workspaceSettingsSchema,
} from "../../src/modules/settings/domain/settings.schema";
describe("settings contracts", () => {
  test("adds missing brochure types once and keeps the team's subsequent choices", () => {
    const blackFriday = { id: "campaign-type-1", name: "Black Friday" };
    const legacy = {
      campaignTypes: [blackFriday],
      defaultCampaignTypeId: blackFriday.id,
    };
    const upgraded = resolveSettings(legacy);
    expect(upgraded.defaultCampaignTypeId).toBe("campaign-type-monthly");
    expect(upgraded.campaignTypes.map(({ name }) => name)).toEqual([
      "Monthly",
      "Black Friday",
      "e-days",
    ]);
    const existing = resolveSettings({
      ...legacy,
      campaignTypes: [
        blackFriday,
        { id: "team-online", name: "e days" },
        { id: "team-monthly", name: "Mujore" },
      ],
    });
    expect(existing.defaultCampaignTypeId).toBe("team-monthly");
    expect(existing.campaignTypes.filter(isEdaysCampaignType)).toMatchObject([
      { id: "team-online" },
    ]);
    const edited = resolveSettings({
      ...upgraded,
      defaultCampaignTypeId: blackFriday.id,
      campaignTypes: upgraded.campaignTypes.filter(
        (type) => !isEdaysCampaignType(type),
      ),
    });
    expect(edited.defaultCampaignTypeId).toBe(blackFriday.id);
    expect(edited.campaignTypes.some(isEdaysCampaignType)).toBe(false);
  });

  test("updates the former brochure default once and respects subsequent choices", () => {
    const previous = { defaultBrochurePresetId: "neptun-current" };
    const monthly = "neptun-broshuramujore-shtator";
    expect(resolveSettings(null).defaultBrochurePresetId).toBe(monthly);
    const upgraded = resolveSettings(previous);
    expect(upgraded.defaultBrochurePresetId).toBe(monthly);
    expect(
      resolveSettings({ ...upgraded, ...previous }).defaultBrochurePresetId,
    ).toBe("neptun-current");
    expect(
      resolveSettings({ defaultBrochurePresetId: "neptun-online" })
        .defaultBrochurePresetId,
    ).toBe("neptun-online");
  });

  test("retains canonical alpha colors in backgrounds, logo rules and price palettes, plus right-side detail placement", () => {
    const input = {
      productDesign: {
        details: { placement: "right" },
        divider: { color: "#11223388" },
      },
      brochure: {
        coverBackground: {
          color: "#12345680",
          image: "",
          gradient: { from: "#00000000", to: "#ffffffff", angle: 90 },
        },
        pricePalette: {
          red: "#ff000088",
          blue: "#11223399",
          blueBand: "#234567aa",
          saving: "#345678bb",
        },
      },
      logoRules: [
        {
          id: "alpha",
          target: "cover",
          background: "color",
          color: "#11223380",
          image: "/brochure-presets/october/neptun-footer.svg",
          enabled: true,
        },
      ],
    };
    expect(workspaceSettingsSchema.safeParse(input).success).toBe(true);
    expect(resolveSettings(input)).toMatchObject(input);
    expect(
      workspaceSettingsSchema.safeParse({
        productDesign: { details: { placement: "outside" } },
      }).success,
    ).toBe(false);
  });
  test("new savings defaults compare the offer price while old explicit rules retain their original basis", () => {
    expect(resolveSettings(null).automaticSavings).toEqual({
      enabled: true,
      amountThreshold: 30,
      basis: "offer-price",
    });
    expect(
      resolveSettings({
        automaticSavings: { enabled: true, amountThreshold: 50 },
      }).automaticSavings,
    ).toEqual({ enabled: true, amountThreshold: 50, basis: "savings-amount" });
    const custom = {
      enabled: false,
      amountThreshold: 25,
      basis: "offer-price",
    };
    expect(
      resolveSettings({ automaticSavings: custom }).automaticSavings,
    ).toEqual(custom);
    expect(
      workspaceSettingsSchema.safeParse({
        automaticSavings: { ...custom, basis: "unknown" },
      }).success,
    ).toBe(false);
  });
  test("legacy settings receive the existing design defaults without dropping fields", () => {
    const settings = resolveSettings({
      stores: [
        { city: "Prishtinë", name: "Store", address: "Street", phone: "123" },
      ],
      contact: { email: "saved@example.test" },
      offerStyle: "card",
      savingMode: "percentage",
      referenceDetail: { keep: true },
    });
    expect(settings).toMatchObject({
      offerStyle: "card",
      savingMode: "percentage",
      referenceDetail: { keep: true },
      brochure: {
        format: "neptun1080x1350",
        layout: "feature3",
        showCoverLogo: true,
        showCoverBand: false,
      },
      stores: [{ id: "store-1", visible: true }],
      contact: { email: "saved@example.test" },
    });
  });
  test("explicit empty lists, false flags and independent backgrounds are retained", () => {
    const base = resolveSettings(null);
    const settings = resolveSettings({
      ...base,
      stores: [],
      campaignTypes: [],
      defaultCampaignTypeId: "",
      brochure: {
        ...base.brochure,
        showCoverLogo: false,
        storesDisplay: "none",
        storesBackground: { color: "#ffffff", image: "", gradient: null },
      },
    });
    expect(settings.stores).toEqual([]);
    expect(settings.campaignTypes).toEqual([]);
    expect(settings.brochure.showCoverLogo).toBe(false);
    expect(settings.brochure.storesBackground.color).toBe("#ffffff");
  });
  test("validates editable product defaults without changing older saved documents", () => {
    const value = resolveSettings({
      productDesign: {
        photo: { mode: "custom", x: 40, scale: 1.2 },
        details: { fill: "outline" },
      },
      brochure: { automaticProductLayout: false },
    });
    expect(value).toMatchObject({
      productDesign: {
        photo: { mode: "custom", x: 40, y: 50, scale: 1.2 },
        details: { fill: "outline", placement: "automatic" },
      },
      brochure: { automaticProductLayout: false },
    });
    expect(
      workspaceSettingsSchema.safeParse({
        productDesign: { photo: { scale: 10 } },
      }).success,
    ).toBe(false);
    expect(
      workspaceSettingsSchema.safeParse({
        productDesign: { typography: { font: "url(unsafe)" } },
      }).success,
    ).toBe(false);
    expect(
      workspaceSettingsSchema.safeParse({
        productDesign: { divider: { color: "red;display:none" } },
      }).success,
    ).toBe(false);
    expect(
      workspaceSettingsSchema.safeParse({
        productDesign: { grid: { horizontal: -1 } },
      }).success,
    ).toBe(false);
  });
  test("rejects invalid dimensions, savings choices, hidden defaults and external assets", () => {
    const settings = resolveSettings(null);
    expect(
      workspaceSettingsSchema.safeParse({
        ...settings,
        brochure: { ...settings.brochure, format: "unknown" },
      }).success,
    ).toBe(false);
    expect(
      workspaceSettingsSchema.safeParse({ ...settings, savingMode: "wrong" })
        .success,
    ).toBe(false);
    expect(
      workspaceSettingsSchema.safeParse({
        ...settings,
        campaignTypes: settings.campaignTypes.map((item) => ({
          ...item,
          visible: false,
        })),
      }).success,
    ).toBe(false);
    expect(
      workspaceSettingsSchema.safeParse({
        ...settings,
        brandAssets: { neptun: "https://external.example/logo.png" },
      }).success,
    ).toBe(false);
  });
});
