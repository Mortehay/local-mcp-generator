import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { placeVehicle, unturned, VEHICLE } from "../sprite-frames.js";

/** A box on three visible wheels: its ground area is the parallelogram between them. */
const wagon = (scale = 1, mirror = false) => sharp(Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="700"><g transform="translate(${mirror ? 900 : 0} 0) scale(${mirror ? -scale : scale} ${scale})">
  <polygon points="100,150 500,100 600,200 600,300 300,350 100,250"/><circle cx="130" cy="260" r="30"/><circle cx="320" cy="370" r="30"/><circle cx="570" cy="310" r="30"/></g></svg>`)).png().toBuffer();

const box = async (png: Buffer) => {
  const { info } = await sharp(png).trim().toBuffer({ resolveWithObject: true });
  return { left: -info.trimOffsetLeft!, top: -info.trimOffsetTop!, width: info.width, height: info.height };
};

describe("vehicle pictures", () => {
  it("have one width and one ground point, whatever size and side they were drawn", async () => {
    const [a, b, c] = await Promise.all([wagon(), wagon(0.7), wagon(1, true)].map(async (p) => placeVehicle(await p, true)));
    const [boxA, boxB, boxC] = await Promise.all([a!, b!, c!].map((x) => box(x.png)));
    for (const x of [boxA!, boxB!, boxC!]) expect(Math.abs(x.width - 720)).toBeLessThanOrEqual(3);
    expect(Math.abs(boxA!.left - boxB!.left)).toBeLessThanOrEqual(4);
    expect(Math.abs(boxA!.top - boxB!.top)).toBeLessThanOrEqual(4);
    // The outer wheels stand near x 115 and 588, y 285 and 335, in a drawing 500 wide that starts at 100.
    const s = a!.scale;
    expect(Math.abs(boxA!.left + (351 - 100) * s - VEHICLE.pivot.x)).toBeLessThan(15);
    expect(Math.abs(boxA!.top + (310 - 100) * s - VEHICLE.pivot.y)).toBeLessThan(15);
    expect(Math.abs(1024 - boxC!.left - boxC!.width - boxA!.left)).toBeLessThanOrEqual(4);
    expect([a!.cutOff, b!.cutOff, c!.cutOff]).toEqual([false, false, false]);
  });

  it("show whether the vehicle was turned to the other side", async () => {
    const source = await sharp(await wagon()).flatten({ background: "#c3c3c6" }).png().toBuffer();
    expect(await unturned(await wagon(0.8), source)).toBeGreaterThan(0.2);
    expect(await unturned(await wagon(0.8, true), source)).toBeLessThan(-0.2);
  });

  it("say when a part is cut off", async () => {
    const cropped = await sharp(await wagon()).extract({ left: 200, top: 0, width: 700, height: 700 }).png().toBuffer();
    expect((await placeVehicle(cropped, true)).cutOff).toBe(true);
    // Scaled up this far, the vehicle no longer fits on the square.
    expect((await placeVehicle(await wagon(), false, 4)).cutOff).toBe(true);
  });
});
