import { searchReuseIdentity } from "../../src/modules/ai/ai-reuse-policy";

const offer = {
  code: "84065743",
  name: "Rapid Bogota",
  brand: "Rapid",
  model: "Bogota",
  details: ["Color: Pink", "Gears: 21"],
};

test("reuses a saved photo after unrelated brochure detail and source changes", () => {
  const newOffer = {
    ...offer,
    details: ["Color: Pink", "Frame: steel"],
    sourceUrl: "https://www.neptun-ks.com/",
  };
  expect(searchReuseIdentity(newOffer, false)).toBe(
    searchReuseIdentity(offer, false),
  );
  expect(searchReuseIdentity(newOffer)).not.toBe(searchReuseIdentity(offer));
});

test("keeps distinct models and color descriptions separate", () => {
  expect(searchReuseIdentity({ ...offer, model: "Horizon" }, false)).not.toBe(
    searchReuseIdentity(offer, false),
  );
  expect(
    searchReuseIdentity({ ...offer, details: ["Color: White"] }, false),
  ).not.toBe(searchReuseIdentity(offer, false));
});
