import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { MudletMapReader } from "mudlet-map-binary-reader";
import { validateCrowdmapConfig } from "./validation.mjs";

const [baseDirectory = ".", option] = process.argv.slice(2);
const configPath = resolve(baseDirectory, "crowdmap.json");
validateCrowdmapConfig(JSON.parse(readFileSync(configPath, "utf8")), configPath);
const mapDirectory = resolve(baseDirectory, "Map");
const mapPath = resolve(mapDirectory, "map");
const file = lstatSync(mapPath, { throwIfNoEntry: false });
if (file && !file.isFile()) throw new Error("Expected Map/map to be a regular file");
if (!file || file.size === 0) {
  if (option !== "--allow-missing") throw new Error("Expected Map/map to be non-empty");
  console.log("No map to export. Add a non-empty Map/map to initialize the repository.");
} else {
  const map = MudletMapReader.readBuffer(readFileSync(mapPath));
  const { mapData, colors } = MudletMapReader.export(map);

  writeFileSync(resolve(mapDirectory, "map.json"), MudletMapReader.exportJson(map, false));
  writeFileSync(resolve(mapDirectory, "map_mini.json"), MudletMapReader.exportJson(map, true));
  writeFileSync(resolve(mapDirectory, "mapExport.json"), JSON.stringify(mapData));
  writeFileSync(resolve(mapDirectory, "colors.json"), JSON.stringify(colors));
}
