import { brochureFixture } from "../fixtures/brochure";
import {
  campaignSchema,
  documentSnapshot,
  postSchema,
} from "../../src/modules/documents/domain/document";

describe("brochure JSON contract", () => {
  test("round-trips an editable Gusht back cover with independent background and text", () => {
    const input = {
      id: "gusht",
      name: "Gusht campaign",
      brochurePresetId: "neptun-broshura-bg-gusht",
      brochureReferenceDesign: "drilonin-gusht",
      includeBackCover: true,
      backBackgroundColor: "#1b5280",
      backBackgroundGradient: { from: "#154c83", to: "#6fabdb", angle: 90 },
      pageArtworks: {
        back: [
          {
            id: "validity",
            type: "text",
            text: "Vlen 3–5 dhjetor",
            fontFamily: "Cera Pro",
            color: "#ffffff",
            fontSize: 4.13,
            x: 11,
            y: 85,
            width: 78,
            height: 4.8,
          },
        ],
      },
      products: [
        {
          code: "existing-offer",
          name: "Offer",
          regular: 349.99,
          sale: 279.99,
        },
      ],
    };
    expect(campaignSchema.parse(input)).toMatchObject(input);
  });

  test("saves translucent colors and right-side product detail choices without changing the brochure", () => {
    const input = {
      id: "alpha",
      name: "Alpha colors",
      products: [{ code: "phone", name: "Phone", detailPlacement: "right" }],
      coverMessageColor: "#11223380",
      coverHeadlineColor: "#445566aa",
      coverRibbonColors: { from: "#11223300", to: "#445566ff" },
      brochureFooter: { from: "#aabbcc80", to: "#ffffff00" },
      pageAppearances: {
        cover: {
          textColor: "#12345680",
          brandColor: "#23456799",
          screenLabelColor: "#345678aa",
        },
      },
    };
    expect(campaignSchema.parse(input)).toMatchObject(input);
    expect(
      campaignSchema.safeParse({
        ...input,
        coverMessageColor: "rgba(1,2,3,.5)",
      }).success,
    ).toBe(false);
    expect(
      campaignSchema.safeParse({
        ...input,
        coverMessageColor: "#112233;display:none",
      }).success,
    ).toBe(false);
  });
  test("validates editable footer geometry and preserves optional page number choices", () => {
    const base = { id: "footer", name: "Offers", products: [] };
    const footer = {
      bottom: 19,
      fadeEnd: true,
      showAwards: false,
      height: 4,
      dateWidth: 34,
      dateText: "Vlen 24–31 tetor",
      from: "#f3432b",
      to: "#205785",
    };
    expect(
      campaignSchema.parse({
        ...base,
        brochureFooter: footer,
        showFooterPageNumber: false,
      }),
    ).toMatchObject({ brochureFooter: footer, showFooterPageNumber: false });
    expect(
      campaignSchema.safeParse({ ...base, brochureFooter: { height: 0 } })
        .success,
    ).toBe(false);
    expect(
      campaignSchema.safeParse({
        ...base,
        brochureFooter: { from: "url(unsafe)" },
      }).success,
    ).toBe(false);
  });
  test("the campaign DTO preserves complete page, bundle, footer and typography options", () => {
    const input = brochureFixture("rich-layout", "/assets/fixture.png");
    expect(campaignSchema.parse(input)).toEqual({
      ...input,
      reviewComments: [],
      reviewHistory: [],
    });
  });

  test("the social DTO retains the same movable product artwork and nested TV wallpaper", () => {
    const input = brochureFixture("social-layout", "/assets/fixture.png");
    expect(postSchema.parse(input)).toEqual(input);
  });
});

it("defaults older campaigns to an opt-in band without losing their saved artwork", () => {
  const original = brochureFixture("legacy", "/image.png");
  delete original.showCoverBand;
  const snapshot = documentSnapshot(
    {
      id: "legacy",
      layout: original as never,
      version: 1,
      created_at: new Date("2026-10-10"),
      updated_at: new Date("2026-10-12"),
    },
    "campaign",
  );
  expect(snapshot.showCoverBand).toBe(false);
  expect(snapshot.createdAt).toBe("2026-10-10T00:00:00.000Z");
  expect(snapshot.updatedAt).toBe("2026-10-12T00:00:00.000Z");
  expect(snapshot.pageArtworks).toEqual(original.pageArtworks);
  expect(original.showCoverBand).toBeUndefined();
  const parsed = campaignSchema.parse({
    id: "defaults",
    name: "Defaults",
    products: [],
  });
  expect(parsed).toMatchObject({
    showCoverBand: false,
    coverMessageColor: "#ffffff",
    coverHeadlineColor: "#ffffff",
    coverTypeColor: "#ffffff",
    coverFooterColor: "#ffffff",
  });
});

it.each([
  ["2026-09-01T14:30:00+02:00", "2026-09-01T14:30:00+02:00"],
  ["2026-09-01", "2026-09-01"],
  ["2026-02-30", "2026-10-10T00:00:00.000Z"],
])(
  "uses a valid saved creation date or falls back to the database date for %s",
  (createdAt, expected) => {
    const snapshot = documentSnapshot(
      {
        id: "legacy",
        layout: campaignSchema.parse({
          id: "legacy",
          name: "Legacy",
          products: [],
          createdAt,
        }),
        version: 1,
        created_at: new Date("2026-10-10"),
        updated_at: new Date("2026-10-12"),
      },
      "campaign",
    );
    expect(snapshot.createdAt).toBe(expected);
  },
);
