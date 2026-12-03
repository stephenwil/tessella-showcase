#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Stephen Wilson (Tessella)
/**
 * Community Tune Submission Validator & Bundler (submit_tune.mjs)
 *
 * Parses a GitHub Issue Form body (or CLI flags), decodes & validates the #song=... share link
 * (or .tsp file) on melodee.wasm, verifies non-silent audio and uniqueness, renders deterministic
 * square cover + wide banner SVGs, writes sim/demos/<id>.tsp + showcase/thumbs/<id>*.svg,
 * appends the entry to showcase/tunes.json, and writes a PR summary + JSON metadata.
 *
 * Zero external npm dependencies (Node 18+ built-ins + melodee.wasm + share.js + tessella_thumbnail.mjs).
 *
 * Usage:
 *   node submit_tune.mjs --showcase-dir . --issue-file issue.md --summary-out pr.md --meta-out meta.json
 *   ISSUE_BODY="..." ISSUE_AUTHOR="alice" ISSUE_NUMBER="12" node submit_tune.mjs --showcase-dir .
 *   node submit_tune.mjs --showcase-dir . --link "https://...#song=..." --title "Night Ferry" --author "@alice" --genre "Ambient" --licence-ok
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { analyzeTsp, coverSvg, bannerSvg, accentColor, audioStats } from "./tessella_thumbnail.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_STUDIO_URL = "https://stephenwil.github.io/tessella-showcase/sim/";
const MAX_TSP_BYTES = 65536;
const RESERVED_IDS = new Set(["index", "tunes", "thumbs", "new", "edit", "submit", "all", "custom", "classic", "community"]);

export function slugifyId(text) {
  return String(text || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
}

function cleanText(val, maxLen = 200) {
  const s = String(val ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!s || s === "_No response_") return "";
  return s.slice(0, maxLen);
}

/** Parse GitHub Issue Form markdown (`### Heading\n\nBody`) into a map of lowercase heading -> raw body. */
export function parseIssueForm(markdown) {
  const text = String(markdown || "").replace(/\r\n/g, "\n");
  const sections = new Map();
  const re = /^###\s+(.+?)\s*$/gm;
  const matches = [...text.matchAll(re)];
  for (let i = 0; i < matches.length; i++) {
    const key = matches[i][1].trim().toLowerCase();
    const start = matches[i].index + matches[i][0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index : text.length;
    const val = text.slice(start, end).trim();
    sections.set(key, val === "_No response_" ? "" : val);
  }
  const pick = (...needles) => {
    for (const [k, v] of sections.entries()) {
      if (needles.some((n) => k.includes(n))) return v;
    }
    return "";
  };

  const licenceRaw = pick("licence", "license", "cc by");
  const licenceChecked = /^\s*[-*]\s*\[[xX]\]/m.test(licenceRaw);

  return {
    title: cleanText(pick("tune title", "title", "name"), 36),
    id: cleanText(pick("tune id", "slug"), 40),
    author: cleanText(pick("author", "creator", "handle"), 60),
    share_link: pick("share link", "song link", "link").trim(),
    genre: cleanText(pick("genre", "style"), 60),
    desc: cleanText(pick("description", "about", "notes"), 360),
    tags: cleanText(pick("tags", "keywords"), 160),
    knobs: cleanText(pick("knob", "performance", "live tip"), 200),
    licenceChecked,
  };
}

function resolveShowcaseLayout(baseDir) {
  const root = path.resolve(baseDir);
  if (fs.existsSync(path.join(root, "sim/melodee.wasm"))) {
    return {
      root,
      wasmPath: path.join(root, "sim/melodee.wasm"),
      sharePath: path.join(root, "sim/share.js"),
      demosDir: path.join(root, "sim/demos"),
      showcaseDir: path.join(root, "showcase"),
      tunesJsonPath: path.join(root, "showcase/tunes.json"),
      thumbsDir: path.join(root, "showcase/thumbs"),
      relPrefix: "",
    };
  }
  if (fs.existsSync(path.join(root, "docs/webapp/sim/melodee.wasm"))) {
    return {
      root,
      wasmPath: path.join(root, "docs/webapp/sim/melodee.wasm"),
      sharePath: path.join(root, "docs/webapp/sim/share.js"),
      demosDir: path.join(root, "docs/webapp/sim/demos"),
      showcaseDir: path.join(root, "docs/webapp/showcase"),
      tunesJsonPath: path.join(root, "docs/webapp/showcase/tunes.json"),
      thumbsDir: path.join(root, "docs/webapp/showcase/thumbs"),
      relPrefix: "docs/webapp/",
    };
  }
  throw new Error(`Could not find sim/melodee.wasm under ${root}`);
}

export async function processSubmission(input, { showcaseDir = ".", dryRun = false, issueNumber = "", maxSeconds = 32 } = {}) {
  const layout = resolveShowcaseLayout(showcaseDir);
  const { decodeSong, songLink, songParam, isTsp, tspName } = await import(pathToFileURL(layout.sharePath).href);
  const errors = [];

  const title = cleanText(input.title, 36);
  const author = cleanText(input.author, 60);
  const genre = cleanText(input.genre, 60) || "Generative";
  const desc = cleanText(input.desc, 360);
  const knobs = cleanText(input.knobs, 200) || "Shape timbre, filter and motion live with K1-K4 on HOME.";
  const rawTags = Array.isArray(input.tags) ? input.tags : String(input.tags || "").split(",");
  const tags = [...new Set(rawTags.map((t) => cleanText(t, 28).toLowerCase()).filter(Boolean))].slice(0, 8);

  if (title.length < 2) errors.push("**Tune title** is required (at least 2 characters).");
  if (!author) errors.push("**Author / Handle** is required (e.g. `@yourhandle` or your name).");
  if (!input.licenceChecked) {
    errors.push("**Licence confirmation** is required: please check the **CC BY 4.0** licence checkbox so the tune can be published on the Showcase.");
  }

  let bytes = null;
  if (input.tspPath) {
    const abs = path.resolve(input.tspPath);
    if (!fs.existsSync(abs)) {
      errors.push(`**.tsp file** not found: \`${input.tspPath}\`.`);
    } else {
      bytes = new Uint8Array(fs.readFileSync(abs));
    }
  } else {
    const linkText = String(input.share_link || "").trim();
    const enc = songParam(linkText) || (/^[A-Za-z0-9_-]{80,}$/.test(linkText) ? linkText : null);
    if (!enc) {
      errors.push("**Share link** must contain a valid Tessella `#song=...` URL from Studio's **🔗 Share link** button.");
    } else {
      try {
        bytes = await decodeSong(enc);
      } catch (err) {
        errors.push(`**Share link** could not be decoded as a Tessella song: ${err.message}`);
      }
    }
  }

  if (bytes) {
    if (!isTsp(bytes)) errors.push("Decoded payload is not a valid `TSP1` Tessella song record.");
    else if (bytes.length > MAX_TSP_BYTES) errors.push(`Decoded .tsp is too large (${bytes.length} bytes > ${MAX_TSP_BYTES}).`);
  }

  const slug = slugifyId(input.id || title);
  if (!slug || slug.length < 2) {
    errors.push("**Tune ID** could not be derived from the title (use letters or digits).");
  } else if (RESERVED_IDS.has(slug)) {
    errors.push(`Tune ID \`${slug}\` is reserved; please choose a different tune title.`);
  }

  // Check catalog uniqueness and duplicate audio before rendering
  const catalog = JSON.parse(fs.readFileSync(layout.tunesJsonPath, "utf8"));
  const tunes = Array.isArray(catalog.tunes) ? catalog.tunes : [];
  if (slug) {
    if (tunes.some((t) => t.id === slug) || fs.existsSync(path.join(layout.demosDir, `${slug}.tsp`))) {
      errors.push(`A tune with ID \`${slug}\` already exists in the Showcase. Please pick a unique title.`);
    }
  }

  if (bytes && errors.length === 0) {
    const sig = Buffer.from(bytes.subarray(16, Math.min(bytes.length, 23000))).toString("base64");
    for (const existing of tunes) {
      const exPath = path.join(layout.demosDir, existing.file);
      if (!fs.existsSync(exPath)) continue;
      const exBytes = fs.readFileSync(exPath);
      const exSig = exBytes.subarray(16, Math.min(exBytes.length, 23000)).toString("base64");
      if (exSig === sig) {
        errors.push(`This tune is identical to an existing Showcase cart (**${existing.name}**, \`${existing.id}\`).`);
        break;
      }
    }
  }

  if (errors.length > 0) return { ok: false, errors };

  // Validate and measure on melodee.wasm
  const wasmBytes = fs.readFileSync(layout.wasmPath);
  let features;
  try {
    features = await analyzeTsp(bytes, { wasmBytes, maxSeconds: Math.max(4, Math.min(60, Number(maxSeconds) || 32)) });
  } catch (err) {
    return { ok: false, errors: [`Engine rejected the .tsp record: ${err.message}`] };
  }

  const stats = audioStats(features);
  if (!stats.audible) {
    return {
      ok: false,
      errors: [`Rendered audio is silent (peak ${stats.peak_dbfs} dBFS). Make sure at least one track plays notes or patterns when Play is pressed.`],
    };
  }

  const resolvedTitle = title || tspName(bytes) || slug.toUpperCase();
  const finalTags = tags.length > 0
    ? tags
    : [...new Set([...features.engines, ...features.generators].map((s) => s.toLowerCase()).filter(Boolean))].slice(0, 4);
  const finalDesc = desc
    || `4-track community tune at ${features.bpm} BPM (${features.scale}) built with ${[...new Set(features.engines.filter(Boolean))].join(", ")}.`;

  const accent = accentColor(features);
  const cover = coverSvg(features, { title: resolvedTitle });
  const banner = bannerSvg(features, { title: resolvedTitle });
  const publicShare = await songLink(bytes, PUBLIC_STUDIO_URL);

  const entry = {
    id: slug,
    name: resolvedTitle,
    file: `${slug}.tsp`,
    author,
    collection: "Community",
    isCustom: true,
    licence: "CC BY 4.0",
    genre,
    bpm: features.bpm,
    scale: features.scale,
    accent,
    engines: features.engines,
    generators: features.generators,
    tags: finalTags,
    desc: finalDesc,
    knobs,
    cover: `thumbs/${slug}.svg`,
    banner: `thumbs/${slug}-wide.svg`,
  };

  const tspRel = `${layout.relPrefix}sim/demos/${slug}.tsp`;
  const coverRel = `${layout.relPrefix}showcase/thumbs/${slug}.svg`;
  const bannerRel = `${layout.relPrefix}showcase/thumbs/${slug}-wide.svg`;
  const tunesJsonRel = `${layout.relPrefix}showcase/tunes.json`;

  if (!dryRun) {
    fs.mkdirSync(layout.demosDir, { recursive: true });
    fs.mkdirSync(layout.thumbsDir, { recursive: true });
    fs.writeFileSync(path.join(layout.demosDir, `${slug}.tsp`), bytes);
    fs.writeFileSync(path.join(layout.thumbsDir, `${slug}.svg`), cover, "utf8");
    fs.writeFileSync(path.join(layout.thumbsDir, `${slug}-wide.svg`), banner, "utf8");
    catalog.tunes = [...tunes, entry];
    fs.writeFileSync(layout.tunesJsonPath, JSON.stringify(catalog, null, 2) + "\n", "utf8");
  }

  const issueRef = issueNumber ? `\n\nCloses #${issueNumber}` : "";
  const summaryMd = [
    `## New Community Tune: ${resolvedTitle}`,
    "",
    `| Field | Value |`,
    `| --- | --- |`,
    `| **ID** | \`${slug}\` |`,
    `| **Author** | ${author} |`,
    `| **Genre** | ${genre} |`,
    `| **Tempo / Scale** | ${features.bpm} BPM · ${features.scale} |`,
    `| **Engines** | ${features.engines.join(", ")} |`,
    `| **Generators** | ${features.generators.join(", ")} |`,
    `| **Accent** | \`${accent}\` |`,
    `| **Audio check** | ✅ Audible (peak ${stats.peak_dbfs} dBFS, active tracks: ${stats.active_tracks.join(", ")}) |`,
    `| **Licence** | CC BY 4.0 (confirmed by submitter) |`,
    `| **Size** | ${bytes.length} bytes |`,
    "",
    `> ${finalDesc}`,
    "",
    `### Audition in Tessella Studio`,
    `[▶ Open "${resolvedTitle}" live in Tessella Studio](${publicShare})`,
    "",
    `### Generated files`,
    `- \`${tspRel}\``,
    `- \`${coverRel}\``,
    `- \`${bannerRel}\``,
    `- \`${tunesJsonRel}\``,
    "",
    `### Maintainer review checklist`,
    `- [ ] Auditioned in Tessella Studio using the link above`,
    `- [ ] Title, author, description and tags look good`,
    `- [ ] Ready to merge and publish on GitHub Pages${issueRef}`,
    "",
  ].join("\n");

  return {
    ok: true,
    dryRun,
    entry,
    audio: stats,
    branch: `tune/${slug}`,
    files: { tsp: tspRel, cover: coverRel, banner: bannerRel, tunes_json: tunesJsonRel },
    share_link: publicShare,
    summary_md: summaryMd,
  };
}

// ------------------------------------------------------------------ CLI

function parseArgs(argv) {
  const out = { showcaseDir: ".", dryRun: false, licenceOk: false, maxSeconds: 32 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === "--showcase-dir") out.showcaseDir = next();
    else if (a === "--issue-file") out.issueFile = next();
    else if (a === "--link") out.link = next();
    else if (a === "--tsp") out.tspPath = next();
    else if (a === "--title") out.title = next();
    else if (a === "--id") out.id = next();
    else if (a === "--author") out.author = next();
    else if (a === "--genre") out.genre = next();
    else if (a === "--desc") out.desc = next();
    else if (a === "--tags") out.tags = next();
    else if (a === "--knobs") out.knobs = next();
    else if (a === "--licence-ok") out.licenceOk = true;
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "--max-seconds") out.maxSeconds = Number(next()) || 32;
    else if (a === "--summary-out") out.summaryOut = next();
    else if (a === "--meta-out") out.metaOut = next();
    else if (a === "--error-out") out.errorOut = next();
    else if (a === "--issue-number") out.issueNumber = next();
    else if (a === "--help" || a === "-h") out.help = true;
  }
  return out;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log([
      "Tessella Community Tune Submission Validator",
      "Usage:",
      "  node submit_tune.mjs --showcase-dir <dir> --issue-file <issue.md> [--summary-out pr.md] [--meta-out meta.json] [--error-out err.md] [--dry-run]",
      "  node submit_tune.mjs --showcase-dir <dir> --link <share-url> --title <name> --author <author> --licence-ok [--genre ...] [--desc ...] [--tags ...]",
    ].join("\n"));
    process.exit(0);
  }

  let input;
  const issueMarkdown = opts.issueFile
    ? fs.readFileSync(opts.issueFile, "utf8")
    : (process.env.ISSUE_BODY || "");

  if (issueMarkdown && !opts.link && !opts.tspPath) {
    input = parseIssueForm(issueMarkdown);
    if (!input.author && process.env.ISSUE_AUTHOR) input.author = `@${process.env.ISSUE_AUTHOR}`;
    if (!input.title && process.env.ISSUE_TITLE) {
      input.title = cleanText(process.env.ISSUE_TITLE.replace(/^\[tune\]\s*/i, ""), 36);
    }
    if (opts.licenceOk) input.licenceChecked = true;
  } else {
    input = {
      title: opts.title || "",
      id: opts.id || "",
      author: opts.author || (process.env.ISSUE_AUTHOR ? `@${process.env.ISSUE_AUTHOR}` : ""),
      share_link: opts.link || "",
      tspPath: opts.tspPath || "",
      genre: opts.genre || "Generative",
      desc: opts.desc || "",
      tags: opts.tags || "",
      knobs: opts.knobs || "",
      licenceChecked: opts.licenceOk,
    };
  }

  const issueNumber = opts.issueNumber || process.env.ISSUE_NUMBER || "";
  const result = await processSubmission(input, {
    showcaseDir: opts.showcaseDir,
    dryRun: opts.dryRun,
    issueNumber,
    maxSeconds: opts.maxSeconds,
  });

  if (!result.ok) {
    const errMd = [
      "### Tune submission could not be validated",
      "",
      "Please fix the following item(s) by editing this issue and we will re-check it automatically:",
      "",
      ...result.errors.map((e) => `- ${e}`),
      "",
    ].join("\n");
    if (opts.errorOut) {
      fs.mkdirSync(path.dirname(path.resolve(opts.errorOut)), { recursive: true });
      fs.writeFileSync(opts.errorOut, errMd, "utf8");
    }
    console.error(errMd);
    process.exit(1);
  }

  if (opts.summaryOut) {
    fs.mkdirSync(path.dirname(path.resolve(opts.summaryOut)), { recursive: true });
    fs.writeFileSync(opts.summaryOut, result.summary_md, "utf8");
  }
  if (opts.metaOut) {
    fs.mkdirSync(path.dirname(path.resolve(opts.metaOut)), { recursive: true });
    fs.writeFileSync(opts.metaOut, JSON.stringify({
      id: result.entry.id,
      name: result.entry.name,
      author: result.entry.author,
      genre: result.entry.genre,
      bpm: result.entry.bpm,
      scale: result.entry.scale,
      accent: result.entry.accent,
      branch: result.branch,
      files: result.files,
      share_link: result.share_link,
      audio: result.audio,
    }, null, 2) + "\n", "utf8");
  }
  console.log(JSON.stringify({ ok: true, id: result.entry.id, name: result.entry.name, bpm: result.entry.bpm, scale: result.entry.scale, accent: result.entry.accent, branch: result.branch, files: result.files }, null, 2));
}
