import { readFileSync } from "node:fs";
import { loadModel } from "../src/index.js";

export const fixture = JSON.parse(readFileSync(new URL("fixtures/parity.json", import.meta.url), "utf8")) as {
  texts: string[];
  short: number;
  fullScores: Record<string, number[]>;
  shortScores: Record<string, number[]>;
};

export const names = Object.keys(fixture.fullScores);

export const load = (name: string) =>
  loadModel(new URL(name === "structure-test" ? "fixtures/structure-test.json" : `../node_modules/pg-checknet/models/${name}.json`, import.meta.url));
