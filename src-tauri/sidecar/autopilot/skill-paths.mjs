import { getOrionHome, skillDiscoveryRootsFor } from "../lib/paths.mjs";

export function buildAutopilotSkillsPaths(orionDir, vaultRoot = getOrionHome()) {
  return skillDiscoveryRootsFor(orionDir, vaultRoot);
}
