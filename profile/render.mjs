import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import * as simpleIcons from 'simple-icons';
import subsetFont from 'subset-font';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const profileDir = resolve(root, 'profile');
const outputDir = resolve(profileDir, 'cards');
const config = JSON.parse(await readFile(resolve(profileDir, 'config.json'), 'utf8'));
const fontPath = resolve(root, 'node_modules/@fontsource/jetbrains-mono/files/jetbrains-mono-latin-400-normal.woff2');
const fontSource = await readFile(fontPath);
const logoIndex = Object.values(simpleIcons)
  .filter((icon) => icon && typeof icon === 'object' && icon.title && icon.path)
  .reduce((icons, icon) => {
    icons.set(normalize(icon.title), icon);
    return icons;
  }, new Map());
const logoAliases = new Map([
  ['html', 'html5'],
  ['x', 'x'],
  ['email', 'email']
]);
// Embedded from Iconify's Simple Icons collection because the pinned package predates this icon.
const logoOverrides = new Map([
  ['affinity', 'M24 2.344v19.312A2.345 2.345 0 0 1 21.656 24H2.344A2.345 2.345 0 0 1 0 21.656V2.344A2.345 2.345 0 0 1 2.344 0h19.312A2.345 2.345 0 0 1 24 2.344M1.758 21.305c0 .517.42.937.938.937h8.226l-4.299-7.445l7.528-13.039h-3.482L1.758 17.192zm11.418-6.866l-2.712-4.698l-1.761 3.051a1.098 1.098 0 0 0 .952 1.647zm9.066 6.873v-6.075H7.799l4.044 7.005h9.462a.937.937 0 0 0 .937-.93m-.937-19.554h-6.232l-4.148 7.185l3.173 5.496h8.144V2.688a.937.937 0 0 0-.937-.93']
]);
const data = await loadGitHubData();
const languageData = data.languages;
const contributionDays = data.contributions.days;
const streaks = getStreaks(contributionDays);
const themeNames = ['light', 'dark'];
const generatedCards = [];

await mkdir(outputDir, { recursive: true });

const avatarPixels = await sharp(resolve(profileDir, config.photo))
  .resize(40, 40, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
  .ensureAlpha()
  .raw()
  .toBuffer();

for (const themeName of themeNames) {
  const theme = config.colors[themeName];
  const creators = [
    ['profile', 300, 270, (tx) => renderProfilePanel(theme, avatarPixels, tx)],
    ['music', 300, 155, (tx) => renderMusicPanel(theme, tx)],
    ['header', 640, 310, (tx) => renderHeader(theme, contributionDays, tx)],
    ['about', 300, 380, (tx) => renderAbout(theme, tx)],
    ['history', 640, 270, (tx) => renderHistory(theme, tx)],
    ['stack', 640, 160, (tx) => renderStack(theme, tx)],
    ['stats', 300, 235, (tx) => renderStats(theme, data, tx)],
    ['languages', 300, 195, (tx) => renderLanguages(theme, languageData, tx, data.fetchedAt)],
    ['streak', 300, 270, (tx) => renderStreak(theme, contributionDays, streaks, data, tx)],
    ['files', 300, 300, (tx) => renderFiles(theme, tx)],
    ['projects-heading', 1280, 76, (tx) => renderProjectsHeading(theme, tx)],
    ...config.projects.map((project, index) => [
      `project-${index + 1}`,
      630,
      projectCardHeight(project),
      (tx) => renderProject(theme, project, data, tx)
    ]),
    ...config.projects.map((project, index) => [
      `repo-${index + 1}`,
      280,
      72,
      (tx) => renderLink(theme, { label: project.name, icon: 'GitHub' }, tx)
    ]),
    ...config.links.map((link, index) => [
      `link-${index + 1}`,
      280,
      72,
      (tx) => renderLink(theme, link, tx)
    ]),
    ['footer', 1280, 120, (tx) => renderFooter(theme, tx)]
  ];

  for (const [name, width, height, renderBody] of creators) {
    const textCharacters = new Set();
    const tx = (value) => {
      const string = String(value);
      for (const character of string) textCharacters.add(character);
      return escapeXml(string);
    };
    const fontScale = width <= 300 ? 1.2 : 1.1;
    const body = renderBody(tx).replace(/font-size="([\d.]+)"/g, (_, size) =>
      `font-size="${(Number(size) * fontScale).toFixed(1)}"`
    );
    for (const match of body.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)) {
      for (const character of decodeXml(match[1])) textCharacters.add(character);
    }
    const title = `${config.name} ${name.replaceAll('-', ' ')} card`;
    for (const character of title) textCharacters.add(character);
    const subset = await subsetFont(fontSource, [...textCharacters].join(''), { targetFormat: 'woff2' });
    const fontBase64 = subset.toString('base64');
    const svg = svgDocument(name, width, height, theme, body, fontBase64, title).replace(/[ \t]+$/gm, '');
    const path = resolve(outputDir, `${name}-${themeName}.svg`);
    await writeFile(path, svg);
    generatedCards.push({ name, themeName, width, height, path: `profile/cards/${name}-${themeName}.svg` });
  }
}

await writeFile(resolve(root, 'README.md'), renderReadme().replace(/[ \t]+$/gm, ''));
await writeFile(resolve(profileDir, 'preview.html'), renderPreview().replace(/[ \t]+$/gm, ''));
await removeStaleCards(generatedCards);
console.log(`Rendered ${generatedCards.length} themed SVG cards, README.md, and profile/preview.html.`);

async function loadGitHubData() {
  let data;
  try {
    data = JSON.parse(await readFile(resolve(profileDir, 'data/github.json'), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error('GitHub data is missing. Run "npm run fetch" before rendering the cards.');
    }
    throw error;
  }
  if (!data.stats || !Array.isArray(data.languages) || !Array.isArray(data.contributions?.days) || data.contributions.days.length === 0) {
    throw new Error('Fetched GitHub data is incomplete; run "npm run fetch" again before rendering.');
  }
  for (const key of ['commits', 'pullRequests', 'issues', 'stars', 'repos']) {
    if (!Number.isFinite(data.stats[key])) throw new Error(`Fetched GitHub data is missing the ${key} count.`);
  }
  return data;
}

function getStreaks(days) {
  let longest = { count: 0, start: '', end: '' };
  let runStart = '';
  let run = 0;
  for (const day of days) {
    if (day.contributionCount > 0) {
      if (run === 0) runStart = day.date;
      run += 1;
      if (run > longest.count) longest = { count: run, start: runStart, end: day.date };
    } else {
      run = 0;
    }
  }

  const today = new Date().toISOString().slice(0, 10);
  let cursor = days.length - 1;
  if (days[cursor]?.date === today && days[cursor].contributionCount === 0) cursor -= 1;
  let current = 0;
  let currentStart = '';
  for (let index = cursor; index >= 0 && days[index].contributionCount > 0; index -= 1) {
    current += 1;
    currentStart = days[index].date;
  }
  return { longest, current, currentStart, currentEnd: days[cursor]?.date ?? '' };
}

function svgDocument(name, width, height, theme, body, fontBase64, title) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(title)}">
  <title>${escapeXml(title)}</title>
  <style>
    @font-face{font-family:JetBrainsMono;src:url(data:font/woff2;base64,${fontBase64}) format('woff2');font-style:normal;font-weight:400}
    text{font-family:JetBrainsMono,monospace;fill:${theme.text}}
    .secondary{fill:${theme.secondary}}
    .px{opacity:0;animation:square-cycle 12s steps(1,end) infinite;animation-fill-mode:both}
    .tile-motion{transform-box:fill-box;transform-origin:center;animation:flip-cycle 12s ease-in-out infinite}
    .log-row{animation:row-cycle 12s steps(1,end) infinite;animation-fill-mode:both}
    .drop{transform-box:fill-box;transform-origin:center;animation:drop-cycle 12s cubic-bezier(.2,.8,.2,1) infinite}
    .branch{stroke-dasharray:0 1000;animation:draw-branch 12s ease-in-out infinite}
    .sweep{animation:sweep-name 12s ease-in-out infinite}
    .highlight{animation:highlight-cycle 12s steps(1,end) infinite}
    @keyframes square-cycle{0%,7%{opacity:0}8%,78%{opacity:1}86%,100%{opacity:0}}
    @keyframes flip-cycle{0%,5%{opacity:0;transform:rotateY(90deg)}9%,78%{opacity:1;transform:rotateY(0)}86%,100%{opacity:0;transform:rotateY(-90deg)}}
    @keyframes row-cycle{0%,7%{opacity:0}8%,78%{opacity:1}86%,100%{opacity:0}}
    @keyframes drop-cycle{0%,7%{opacity:0;transform:translateY(-42px)}11%,78%{opacity:1;transform:translateY(0)}86%,100%{opacity:0;transform:translateY(28px)}}
    @keyframes draw-branch{0%,8%{stroke-dasharray:0 1000}28%,80%{stroke-dasharray:1000 0}90%,100%{stroke-dasharray:0 1000}}
    @keyframes sweep-name{0%,22%{transform:translateX(-180px);opacity:0}25%{opacity:.5}42%{transform:translateX(300px);opacity:0}100%{transform:translateX(300px);opacity:0}}
    @keyframes highlight-cycle{0%,8%{opacity:0}10%,80%{opacity:1}88%,100%{opacity:0}}
    @media(prefers-reduced-motion:reduce){.px,.tile-motion,.log-row,.drop,.branch,.sweep,.highlight{animation:none!important;opacity:1!important;transform:none!important;stroke-dasharray:1000 0!important}}
  </style>
  <defs>
    <pattern id="work-grid" width="12" height="12" patternUnits="userSpaceOnUse"><path d="M12 0H0V12" fill="none" stroke="${theme.border}" stroke-width=".5" stroke-opacity=".16"/></pattern>
  </defs>
  <rect width="${width}" height="${height}" fill="${theme.background}"/>
  <rect x="1" y="1" width="${width - 2}" height="${height - 2}" fill="${theme.card}" stroke="${theme.border}" stroke-width="1"/>
  <rect x="2" y="2" width="${width - 4}" height="18" fill="${theme.background}"/>
  <line x1="2" y1="20" x2="${width - 2}" y2="20" stroke="${theme.border}" stroke-width="1"/>
  <rect x="8" y="8" width="4" height="4" fill="${theme.accent}"/>
  <rect x="16" y="8" width="4" height="4" fill="${theme.border}"/>
  <rect x="24" y="8" width="4" height="4" fill="${theme.border}"/>
  <text x="36" y="13" font-size="7" class="secondary">${escapeXml(title)}</text>
  <rect x="${width - 11}" y="7" width="4" height="4" fill="${theme.accent}"/>
  ${body}
</svg>
`;
}

function renderProfilePanel(theme, pixels, tx) {
  const avatar = renderAvatarPixels(theme, pixels, 18, 38, 2.3, 1.8);
  const role = wrap(config.role, 37);
  const bio = wrap(config.bio, 43);
  return `
    <text x="118" y="53" font-size="20">${tx(config.name)}</text>
    <text x="118" y="70" font-size="8" class="secondary">${tx(`PROFILE / SINCE ${config.started}`)}</text>
    <g>${avatar}</g>
    <line x1="16" y1="137" x2="284" y2="137" stroke="${theme.border}" stroke-width="1"/>
    ${role.map((line, index) => `<text x="18" y="${155 + index * 12}" font-size="8.5">${tx(line)}</text>`).join('')}
    <text x="18" y="188" font-size="8" class="secondary">${tx(config.location.toUpperCase())}</text>
    ${bio.map((line, index) => `<text x="18" y="${210 + index * 11}" font-size="8" class="secondary">${tx(line)}</text>`).join('')}
    <text x="18" y="253" font-size="8" class="secondary">${tx(`NOW / ${config.projects[1].name.toUpperCase()}`)}</text>
    <text x="18" y="264" font-size="7" class="secondary">${tx('GAME PROJECT / DIGITAL PRESENCE')}</text>
  `;
}

function renderMusicPanel(theme, tx) {
  const squares = [];
  for (let row = 0; row < 8; row += 1) {
    for (let column = 0; column < 8; column += 1) {
      const shade = (row * 3 + column * 5 + (row * column)) % 5;
      squares.push(`<rect x="${18 + column * 9}" y="${39 + row * 9}" width="7" height="7" fill="${theme.squares[shade]}"/>`);
    }
  }
  const bars = Array.from({ length: 14 }, (_, index) => {
    const height = 5 + ((index * 7 + 3) % 20);
    return `<rect class="px" style="animation-delay:${index * 90}ms" x="${112 + index * 11}" y="${112 - height}" width="5" height="${height}" fill="${theme.accent}"/>`;
  }).join('');
  return `
    <rect x="15" y="36" width="79" height="79" fill="${theme.background}" stroke="${theme.border}" stroke-width="1"/>
    ${squares.join('')}
    <text x="112" y="48" font-size="8" class="secondary">${tx('NOW PLAYING / WEB')}</text>
    <text x="112" y="66" font-size="10">${tx(config.projects[0].name.toUpperCase())}</text>
    <text x="112" y="81" font-size="7.5" class="secondary">${tx('PERSONAL MUSIC PLAYER')}</text>
    ${bars}
    <line x1="15" y1="129" x2="285" y2="129" stroke="${theme.border}" stroke-width="1"/>
    <text x="15" y="147" font-size="7.5" class="secondary">${tx('A PERSONAL ARCHIVE / DIGITAL PLAYER')}</text>
  `;
}

function renderAvatarPixels(theme, pixels, startX, startY, pitch, cell) {
  const avatar = [];
  for (let y = 0; y < 40; y += 1) {
    for (let x = 0; x < 40; x += 1) {
      const offset = (y * 40 + x) * 4;
      const alpha = pixels[offset + 3];
      const luminance = (pixels[offset] * 0.2126 + pixels[offset + 1] * 0.7152 + pixels[offset + 2] * 0.0722) / 255;
      const shade = Math.round((theme === config.colors.light ? 1 - luminance : luminance) * 4);
      const fill = alpha < 24 ? theme.card : theme.squares[Math.max(0, Math.min(4, shade))];
      avatar.push(`<rect x="${startX + x * pitch}" y="${startY + y * pitch}" width="${cell}" height="${cell}" fill="${fill}"/>`);
    }
  }
  return avatar.join('');
}

function renderHeader(theme, days, tx) {
  const sortedDays = [...days].sort((a, b) => a.date.localeCompare(b.date));
  const firstWeekday = new Date(`${sortedDays[0].date}T00:00:00Z`).getUTCDay();
  const weekCount = Math.ceil((sortedDays.length + firstWeekday) / 7);
  const graph = [];
  const weeklyTotals = Array.from({ length: weekCount }, () => 0);
  sortedDays.forEach((day, index) => {
    const cell = index + firstWeekday;
    const column = Math.floor(cell / 7);
    const row = cell % 7;
    const count = Number(day.contributionCount) || 0;
    const level = count === 0 ? 0 : count < 3 ? 1 : count < 6 ? 2 : count < 10 ? 3 : 4;
    weeklyTotals[column] += count;
    graph.push(`<rect class="px" style="animation-delay:${index * 2}ms" x="${32 + column * 10}" y="${49 + row * 10}" width="7" height="7" fill="${theme.squares[level]}"/>`);
  });
  const maxWeekly = Math.max(1, ...weeklyTotals);
  const waveform = weeklyTotals.map((total, index) => {
    const height = Math.max(2, Math.round((total / maxWeekly) * 37));
    return `<rect x="${260 + index * 5.8}" y="${224 - height}" width="3" height="${height}" fill="${theme.accent}" opacity=".28"/>`;
  }).join('');
  const letters = pixelLetters(config.name);
  const nameTiles = [];
  let order = 0;
  const unit = 8;
  const pitch = 10;
  for (let row = 0; row < 7; row += 1) {
    for (let column = 0; column < letters[0].length; column += 1) {
      if (letters[row][column] === '1') {
        nameTiles.push(`<rect class="highlight" style="animation-delay:${order++ * 18}ms" x="${32 + column * pitch}" y="${158 + row * pitch}" width="${unit}" height="${unit}" fill="${theme.accent}"/>`);
      }
    }
  }
  const bio = wrap(config.bio, 77);
  return `
    <rect x="22" y="31" width="596" height="91" fill="url(#work-grid)" opacity=".55"/>
    <text x="32" y="38" font-size="8" class="secondary">${tx('ACTIVITY / CONTRIBUTIONS / 365 DAYS')}</text>
    ${graph.join('')}
    ${waveform}
    <text x="32" y="146" font-size="8" class="secondary">${tx('IDENTITY / LUCKNOW, INDIA')}</text>
    ${nameTiles.join('')}
    <text x="32" y="246" font-size="8.5">${tx(config.role)}</text>
    ${bio.map((line, index) => `<text x="32" y="${267 + index * 12}" font-size="8" class="secondary">${tx(line)}</text>`).join('')}
  `;
}

function renderAbout(theme, tx) {
  const rows = config.about.map((commit, index) => {
    const hash = createHash('sha1').update(`${commit.message}\n${commit.date}`).digest('hex').slice(0, 7);
    const message = wrap(commit.message, 48);
    const y = 44 + index * 78;
    return `
      <g class="log-row" style="animation-delay:${index * 240}ms">
      <rect x="12" y="${y}" width="276" height="68" fill="${theme.background}" stroke="${theme.border}" stroke-width="1"/>
      <text x="20" y="${y + 13}" font-size="7" class="secondary">${tx(String(index + 1).padStart(2, '0'))}</text>
      <text x="43" y="${y + 13}" font-size="7" class="secondary">${tx(commit.date.toUpperCase())}</text>
      ${message.slice(0, 5).map((line, lineIndex) => `<text x="20" y="${y + 27 + lineIndex * 9}" font-size="7.2">${tx(line)}</text>`).join('')}
      <text x="20" y="${y + 65}" font-size="6.5" class="secondary">${tx(hash)}</text>
      <rect class="px" style="animation-delay:${index * 120}ms" x="272" y="${y + 8}" width="6" height="6" fill="${theme.accent}"/>
      </g>
    `;
  }).join('');
  return `
    <text x="14" y="38" font-size="8" class="secondary">${tx('ABOUT / RECENT ACTIVITY')}</text>
    <text x="14" y="366" font-size="6.5" class="secondary">${tx(`${config.about.length} ENTRIES / NEWEST FIRST`)}</text>
    ${rows}
  `;
}

function renderHistory(theme, tx) {
  const rows = config.about.map((commit, index) => {
    const hash = createHash('sha1').update(`${commit.message}\n${commit.date}`).digest('hex').slice(0, 7);
    const message = wrap(commit.message, 61);
    const y = 68 + index * 50;
    return `
      <g class="log-row" style="animation-delay:${index * 260}ms">
        <text x="16" y="${y}" font-size="7" class="secondary">${tx(String(index + 1).padStart(2, '0'))}</text>
        <rect x="37" y="${y - 9}" width="7" height="7" fill="${theme.accent}"/>
        <text x="54" y="${y}" font-size="8" class="secondary">${tx(hash)}</text>
        <text x="618" y="${y}" font-size="7" text-anchor="end" class="secondary">${tx(commit.date)}</text>
        ${message.slice(0, 3).map((line, lineIndex) => `<text x="128" y="${y + lineIndex * 10}" font-size="7.5">${tx(line)}</text>`).join('')}
      </g>
    `;
  }).join('');
  return `
    <rect x="12" y="31" width="616" height="22" fill="${theme.background}" stroke="${theme.border}" stroke-width="1"/>
    <text x="20" y="45" font-size="7" class="secondary">${tx('~/profile $ git log --graph --oneline')}</text>
    <text x="601" y="45" text-anchor="end" font-size="7" class="secondary">${tx('HEAD -> main')}</text>
    <line x1="40" y1="60" x2="40" y2="230" stroke="${theme.border}" stroke-width="1"/>
    ${rows}
    <text x="18" y="256" font-size="7" class="secondary">${tx('COMMIT HISTORY / NEWEST FIRST')}</text>
  `;
}

function renderStack(theme, tx) {
  const tileWidth = 70;
  const tileHeight = 50;
  const top = 43;
  const tiles = config.stack.map((label, index) => {
    const column = index % 8;
    const row = Math.floor(index / 8);
    const x = 12 + column * 77;
    const y = top + row * 56;
    return `
      <g class="tile-motion" style="animation-delay:${index * 115}ms">
        <rect x="${x}" y="${y}" width="${tileWidth}" height="${tileHeight}" fill="${theme.background}" stroke="${theme.border}" stroke-width="1"/>
        ${logoSvg(label, x + 27, y + 5, 16, theme)}
        <text x="${x + tileWidth / 2}" y="${y + 42}" text-anchor="middle" font-size="6.5">${tx(label)}</text>
        <rect class="px" style="animation-delay:${index * 3}ms" x="${x + 5}" y="${y + 5}" width="4" height="4" fill="${theme.accent}"/>
      </g>
    `;
  }).join('');
  return `
    <text x="12" y="38" font-size="8" class="secondary">${tx('TOOLS / VERIFIED STACK')}</text>
    ${tiles}
  `;
}

function renderStats(theme, source, tx) {
  const stats = source.stats;
  const keys = [
    ['Commits', stats.commits],
    ['PRs', stats.pullRequests],
    ['Issues', stats.issues],
    ['Stars', stats.stars],
    ['Repos', stats.repos]
  ];
  const barBase = 185;
  const maxHeight = 94;
  const maxValue = Math.max(1, ...keys.map(([, value]) => Number(value) || 0));
  const bars = keys.map(([label, rawValue], index) => {
    const value = Number(rawValue) || 0;
    const height = value === 0 ? 0 : Math.max(12, Math.round((Math.log10(value + 1) / Math.log10(maxValue + 1)) * maxHeight));
    const x = 22 + index * 54;
    const blocks = Math.ceil(height / 11);
    const squares = Array.from({ length: blocks }, (_, block) => {
      const y = barBase - (block + 1) * 11;
      const fill = theme.squares[Math.min(theme.squares.length - 1, Math.floor(block / Math.max(1, blocks / 4)) + 1)];
      return `<rect class="drop" style="animation-delay:${(index * 12 + block) * 55}ms" x="${x}" y="${y}" width="30" height="8" fill="${fill}"/>`;
    }).join('');
    return `
      <text x="${x + 15}" y="${barBase - height - 7}" text-anchor="middle" font-size="8">${tx(value)}</text>
      ${squares}
      <text x="${x + 15}" y="204" text-anchor="middle" font-size="6" class="secondary">${tx(label.toUpperCase())}</text>
    `;
  }).join('');
  return `
    <text x="14" y="52" font-size="8" class="secondary">${tx('SYSTEM / GITHUB METRICS')}</text>
    ${liveDataLabel(theme, tx, source.fetchedAt, 300)}
    <line x1="18" y1="${barBase}" x2="282" y2="${barBase}" stroke="${theme.border}" stroke-width="1"/>
    ${bars}
    <text x="18" y="229" font-size="6.5" class="secondary">${tx('COMMITS / PULLS / ISSUES / STARS / REPOS')}</text>
  `;
}

function renderLanguages(theme, languages, tx, fetchedAt) {
  const sortedLanguages = [...languages].sort((left, right) => right.percentage - left.percentage);
  const entries = sortedLanguages.length > 5
    ? [
      ...sortedLanguages.slice(0, 4),
      { name: 'Other', percentage: sortedLanguages.slice(4).reduce((total, item) => total + item.percentage, 0) }
    ]
    : sortedLanguages.slice(0, 5);
  const percentages = allocatePercentages(entries);
  const fills = [];
  const colors = entries.map((_, index) => theme.squares[Math.min(4, index + 1)]);
  const cellsPerRow = 10;
  let cellIndex = 0;
  entries.forEach((entry, entryIndex) => {
    for (let count = 0; count < percentages[entryIndex]; count += 1) {
      const row = Math.floor(cellIndex / cellsPerRow);
      const column = cellIndex % cellsPerRow;
      fills.push(`<rect class="px" style="animation-delay:${cellIndex * 3}ms" x="${14 + column * 10.5}" y="${76 + row * 10.5}" width="7" height="7" fill="${colors[entryIndex]}"/>`);
      cellIndex += 1;
    }
  });
  while (cellIndex < 100) {
    const row = Math.floor(cellIndex / cellsPerRow);
    const column = cellIndex % cellsPerRow;
    fills.push(`<rect x="${14 + column * 10.5}" y="${76 + row * 10.5}" width="7" height="7" fill="${theme.squares[0]}"/>`);
    cellIndex += 1;
  }
  const legend = entries.map((entry, index) => {
    const x = 150;
    const y = 82 + index * 25;
    return `
      <rect x="${x}" y="${y - 6}" width="7" height="7" fill="${colors[index]}"/>
      <text x="${x + 13}" y="${y}" font-size="7">${tx(entry.name)}</text>
      <text x="284" y="${y}" text-anchor="end" font-size="6.5" class="secondary">${tx(`${percentages[index]}%`)}</text>
    `;
  }).join('') || `<text x="150" y="90" font-size="7" class="secondary">${tx('No public language data')}</text>`;
  return `
    <text x="14" y="52" font-size="8" class="secondary">${tx('SYSTEM / LANGUAGE MIX')}</text>
    ${liveDataLabel(theme, tx, fetchedAt, 300)}
    <text x="14" y="68" font-size="6.5" class="secondary">${tx('REPOSITORY BYTE SHARE')}</text>
    ${fills.join('')}
    ${legend}
  `;
}

function renderStreak(theme, days, streaks, source, tx) {
  const palette = getStreakPalette(theme);
  const graph = [];
  const sortedDays = [...days].sort((a, b) => a.date.localeCompare(b.date));
  const recentDays = sortedDays.slice(-84);
  const firstWeekday = new Date(`${recentDays[0].date}T00:00:00Z`).getUTCDay();
  const longestDays = new Set();
  if (streaks.longest.count > 0) {
    for (let day = streaks.longest.start; day <= streaks.longest.end; day = incrementDate(day)) longestDays.add(day);
  }

  recentDays.forEach((day, index) => {
    const cell = index + firstWeekday;
    const column = Math.floor(cell / 7);
    const row = cell % 7;
    const x = 18 + column * 18;
    const y = 76 + row * 18;
    const count = Number(day.contributionCount) || 0;
    const level = count === 0 ? 0 : count < 3 ? 1 : count < 6 ? 2 : count < 10 ? 3 : 4;
    graph.push(`<rect x="${x}" y="${y}" width="13" height="13" fill="${palette.squares[level]}" stroke="${palette.border}" stroke-width=".6"/>`);
    if (longestDays.has(day.date)) graph.push(`<rect class="highlight" x="${x - 1}" y="${y - 1}" width="15" height="15" fill="none" stroke="${theme.accent}" stroke-width="1"/>`);
  });

  const currentDate = dateRange(streaks.currentStart, streaks.currentEnd);
  const longestDate = dateRange(streaks.longest.start, streaks.longest.end);
  return `
    <text x="14" y="52" font-size="8" class="secondary">${tx('ACTIVITY / RECENT WEEKS')}</text>
    ${liveDataLabel(theme, tx, source.fetchedAt, 300)}
    <rect x="12" y="63" width="276" height="137" fill="${theme.background}" stroke="${theme.border}" stroke-width="1"/>
    ${graph.join('')}
    <rect x="12" y="207" width="88" height="52" fill="${theme.background}" stroke="${theme.border}" stroke-width="1"/>
    <rect x="106" y="207" width="88" height="52" fill="${theme.background}" stroke="${theme.border}" stroke-width="1"/>
    <rect x="200" y="207" width="88" height="52" fill="${theme.background}" stroke="${theme.border}" stroke-width="1"/>
    <text x="18" y="220" font-size="6" class="secondary">${tx('TOTAL')}</text>
    <text x="18" y="239" font-size="12">${tx(source.contributions.total)}</text>
    <text x="112" y="220" font-size="6" class="secondary">${tx('CURRENT')}</text>
    <text x="112" y="239" font-size="10">${tx(`${streaks.current} DAYS`)}</text>
    <text x="112" y="252" font-size="4.5" class="secondary">${tx(currentDate)}</text>
    <text x="206" y="220" font-size="6" class="secondary">${tx('LONGEST')}</text>
    <text x="206" y="239" font-size="10">${tx(`${streaks.longest.count} DAYS`)}</text>
    <text x="206" y="252" font-size="4.5" class="secondary">${tx(longestDate)}</text>
  `;
}

function getStreakPalette(theme) {
  return {
    border: theme.border,
    squares: theme.squares
  };
}

function renderFiles(theme, tx) {
  const projectRows = config.projects.map((project, index) => {
    const name = project.githubRepository.split('/').at(-1);
    const language = project.language;
    const y = 71 + index * 36;
    return `
      <rect x="17" y="${y - 9}" width="10" height="8" fill="none" stroke="${theme.accent}" stroke-width="1"/>
      <text x="35" y="${y}" font-size="7">${tx(name)}</text>
      <text x="282" y="${y}" text-anchor="end" font-size="6" class="secondary">${tx(language)}</text>
      <line x1="16" y1="${y + 10}" x2="284" y2="${y + 10}" stroke="${theme.border}" stroke-width=".6"/>
    `;
  }).join('');
  const linkRows = config.links.map((link, index) => {
    const column = index % 2;
    const row = Math.floor(index / 2);
    const x = 17 + column * 137;
    const y = 238 + row * 22;
    return `${logoSvg(link.icon, x, y - 10, 10, theme)}<text x="${x + 15}" y="${y}" font-size="6.5">${tx(link.label)}</text>`;
  }).join('');
  return `
    <text x="14" y="38" font-size="8" class="secondary">${tx('FILES / PROJECTS')}</text>
    <text x="16" y="56" font-size="6" class="secondary">${tx(`~/${config.username.toUpperCase()}/WORKSPACES`)}</text>
    ${projectRows}
    <line x1="16" y1="218" x2="284" y2="218" stroke="${theme.border}" stroke-width="1"/>
    <text x="16" y="231" font-size="6.5" class="secondary">${tx('PLACES / SHORTCUTS')}</text>
    ${linkRows}
  `;
}

function renderProjectsHeading(theme, tx) {
  return `
    <text x="36" y="31" font-size="8" class="secondary">${tx(`WORKSPACE / SELECTED PROJECTS / ${String(config.projects.length).padStart(2, '0')}`)}</text>
    <text x="36" y="61" font-size="17">${tx('PROJECTS')}</text>
    <text x="1228" y="52" font-size="8" text-anchor="end" class="secondary">OPEN PANELS / BUILDING / SHIPPED</text>
  `;
}

function projectCardHeight(project) {
  const descriptionLines = Math.min(8, wrap(project.description, 77).length);
  return 164 + descriptionLines * 15;
}

function renderProject(theme, project, source, tx) {
  const fetchedProject = source.projects?.[project.name];
  const language = project.languageOverride
    ? project.language
    : fetchedProject?.language ?? project.language ?? 'Not fetched';
  const description = wrap(project.description, 77).slice(0, 8);
  const tagsY = 134 + description.length * 15;
  const tags = project.tags.map((tag, index) => {
    const x = 30 + index * 174;
    const width = Math.max(70, tag.length * 7 + 18);
    return `
      <rect x="${x}" y="${tagsY}" width="${width}" height="20" fill="none" stroke="${theme.border}" stroke-width="1.5"/>
      <text x="${x + 9}" y="${tagsY + 14}" font-size="9" class="secondary">${tx(tag)}</text>
    `;
  }).join('');
  const accent = theme.squares[1 + (config.projects.indexOf(project) % 4)];
  return `
    <rect class="px" style="--i:0" x="30" y="32" width="8" height="8" fill="${accent}"/>
    <text x="30" y="59" font-size="17">${tx(project.name)}</text>
    <rect x="30" y="76" width="10" height="10" fill="${accent}"/>
    <text x="48" y="85" font-size="10" class="secondary">${tx(language)}</text>
    <line x1="30" y1="99" x2="598" y2="99" stroke="${theme.border}" stroke-width="1.5"/>
    ${description.map((line, index) => `<text x="30" y="${123 + index * 15}" font-size="10.5">${tx(line)}</text>`).join('')}
    ${tags}
  `;
}

function renderLink(theme, link, tx) {
  const fontSize = link.label.length > 22 ? 10 : 13;
  return `
    <rect x="1" y="1" width="278" height="70" fill="${theme.card}" stroke="${theme.border}" stroke-width="2"/>
    ${logoSvg(link.icon, 24, 27, 25, theme)}
    <text x="64" y="49" font-size="${fontSize}">${tx(link.label)}</text>
    <rect class="px" style="--i:0" x="257" y="12" width="8" height="8" fill="${theme.squares[3]}"/>
  `;
}

function renderFooter(theme, tx) {
  const progress = Array.from({ length: 60 }, (_, index) => {
    const fill = theme.squares[index < 50 ? Math.min(4, Math.floor(index / 11) + 1) : 0];
    return `<rect class="px" style="animation-delay:${index * 3}ms" x="${190 + index * 15}" y="91" width="10" height="10" fill="${fill}"/>`;
  }).join('');
  return `
    <text x="48" y="43" font-size="12" class="secondary">LAST STEP / DEPLOY</text>
    <text x="48" y="71" font-size="16">${tx('$ git push origin main')}</text>
    ${progress}
    <text x="1090" y="99" font-size="11">${tx('Everything up-to-date')}</text>
  `;
}

function renderReadme() {
  const picture = (name, alt, width = '100%') => `
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="profile/cards/${name}-dark.svg">
  <img src="profile/cards/${name}-light.svg" width="${width}" alt="${escapeHtml(alt)}">
</picture>`.trim();
  const projectCards = config.projects.map((project, index) => {
    const image = picture(`project-${index + 1}`, `${project.name}: ${project.description}`, '49%');
    return `<a href="${escapeHtml(project.url || project.githubUrl)}">${image}</a>`;
  });
  const repoCards = config.projects.map((project, index) =>
    `<a href="${escapeHtml(project.githubUrl)}">${picture(`repo-${index + 1}`, `${project.name} GitHub repository`, '23%')}</a>`
  );
  const linkCards = config.links.map((link, index) =>
    `<a href="${escapeHtml(link.url)}">${picture(`link-${index + 1}`, `${link.label} — ${link.url}`, '23%')}</a>`
  );
  const paragraph = (cards) => `<p>\n${cards.join('\n')}\n</p>`;
  const centeredParagraph = (cards) => `<p align="center">\n${cards.join('\n')}\n</p>`;
  const labeledCenteredParagraph = (label, cards) =>
    `<p align="center"><sub>${label}</sub><br>\n${cards.join('\n')}\n</p>`;
  const stacked = (cards) => cards.join('<br><br>\n');
  const workstation = `
${picture('header', `${config.name} contribution visualization and profile identity`)}
<table width="100%" cellpadding="0" cellspacing="0">
  <tbody>
    <tr>
      <td width="33.33%" valign="top">
        ${stacked([
    picture('profile', 'ASH profile, role, location, and current project'),
    `<a href="${escapeHtml(config.projects[0].url)}">${picture('music', 'Ashlovesmusic album-art player panel')}</a>`,
    picture('languages', 'Programming languages by repository size')
  ])}
      </td>
      <td width="33.33%" valign="top">
        ${stacked([
    picture('about', 'Recent commits in a track-list layout'),
    picture('stats', 'GitHub statistics monitor')
  ])}
      </td>
      <td width="33.34%" valign="top">
        ${stacked([
    picture('streak', 'Recent contribution activity and streaks'),
    picture('files', 'Project file manager and important links')
  ])}
      </td>
    </tr>
  </tbody>
</table>
<br><br>
${picture('history', 'Git log history in an editor-style panel')}
<br><br>
${picture('stack', `Verified tools and technologies: ${config.stack.join(', ')}`)}`;
  const lowerSections = [
    picture('projects-heading', 'Workspace / selected projects'),
    paragraph(projectCards.slice(0, 2)),
    paragraph(projectCards.slice(2, 4)),
    labeledCenteredParagraph('REPOSITORY LINKS', repoCards),
    labeledCenteredParagraph('SOCIAL / CONTACT', linkCards.slice(0, 3)),
    centeredParagraph(linkCards.slice(3)),
    picture('footer', 'git push origin main — Everything up-to-date')
  ];
  return `<!-- Generated from profile/config.json by profile/render.mjs. -->\n\n${workstation}\n\n${lowerSections.join('\n\n')}\n`;
}

function renderPreview() {
  const brandName = `${config.username[0].toUpperCase()}${config.username.slice(1)}`;
  const card = (themeName, name, alt, width = '100%') =>
    `<img src="cards/${name}-${themeName}.svg" width="${width}" alt="${escapeHtml(alt)}">`;
  const themeSection = (themeName) => {
    const projectCards = config.projects.map((project, index) =>
      `<a href="${escapeHtml(project.url || project.githubUrl)}">${card(themeName, `project-${index + 1}`, `${project.name}: ${project.description}`)}</a>`
    );
    const repoCards = config.projects.map((project, index) =>
      `<a href="${escapeHtml(project.githubUrl)}">${card(themeName, `repo-${index + 1}`, `${project.name} GitHub repository`)}</a>`
    );
    const buttons = config.links.map((link, index) =>
      `<a href="${escapeHtml(link.url)}">${card(themeName, `link-${index + 1}`, `${link.label} link`)}</a>`
    );
    return `
  <main class="preview ${themeName}">
    <div class="titlebar">
      <div class="traffic-lights" aria-hidden="true"><span></span><span></span><span></span></div>
      <span class="window-title">${escapeHtml(brandName)}</span>
      <span class="titlebar-spacer" aria-hidden="true"></span>
    </div>
    <div class="window-body">
      <div class="workstation">
        <div class="full">${card(themeName, 'header', 'ASH contribution visualization and profile identity')}</div>
        <div class="monitor-panels">
          <div class="column left-column">
            ${card(themeName, 'profile', 'ASH profile, role, location, and current project')}
            <a href="${escapeHtml(config.projects[0].url)}">${card(themeName, 'music', 'Ashlovesmusic album-art player panel')}</a>
            ${card(themeName, 'languages', 'Programming languages by repository size')}
          </div>
          <div class="column center-column">
            ${card(themeName, 'about', 'Recent commits in a track-list layout')}
            ${card(themeName, 'stats', 'GitHub statistics monitor')}
          </div>
          <div class="column right-column">
            ${card(themeName, 'streak', 'Recent contribution activity and streaks')}
            ${card(themeName, 'files', 'Project file manager and important links')}
          </div>
        </div>
        <div class="full">${card(themeName, 'history', 'Git log history in an editor-style panel')}</div>
        <div class="full">${card(themeName, 'stack', 'Verified tools and technologies')}</div>
      </div>
      <div class="full">${card(themeName, 'projects-heading', 'Projects')}</div>
      <div class="gallery">${projectCards.join('')}</div>
      <div class="section-label">REPOSITORY LINKS</div>
      <div class="buttons repo-buttons">${repoCards.join('')}</div>
      <div class="section-label">SOCIAL / CONTACT</div>
      <div class="buttons link-buttons">${buttons.join('')}</div>
      <div class="full">${card(themeName, 'footer', 'Git push status')}</div>
    </div>
  </main>`;
  };
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(brandName)} — profile cards preview</title>
  <style>
    :root{color-scheme:light;background:#d9dce4;color:#1e0b0c;font:14px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;--section-gap:12px}
    *{box-sizing:border-box}
    body{min-height:100vh;margin:0;padding:16px 32px 32px;background:radial-gradient(ellipse at 12% 8%,rgba(255,238,222,.95),transparent 34%),radial-gradient(ellipse at 88% 16%,rgba(206,225,230,.9),transparent 36%),linear-gradient(145deg,#d5dce7,#e9d8d2 55%,#cbd9dc)}
    .desktop{max-width:1360px;margin:0 auto}
    .preview{max-width:1280px;margin:0 auto 32px;overflow:hidden;border:1px solid rgba(255,255,255,.65);border-radius:16px;box-shadow:0 18px 48px rgba(28,24,35,.18),0 2px 6px rgba(28,24,35,.1)}
    .titlebar{position:relative;display:flex;align-items:center;justify-content:space-between;height:44px;padding:0 16px;border-bottom:1px solid rgba(100,82,82,.14);background:rgba(248,245,244,.9)}
    .dark .titlebar{border-color:rgba(255,255,255,.08);background:rgba(37,26,28,.96)}
    .traffic-lights{display:flex;gap:8px}
    .traffic-lights span{width:12px;height:12px;border-radius:50%;box-shadow:inset 0 0 0 1px rgba(0,0,0,.1)}
    .traffic-lights span:nth-child(1){background:#ff5f57}
    .traffic-lights span:nth-child(2){background:#febc2e}
    .traffic-lights span:nth-child(3){background:#28c840}
    .window-title{position:absolute;left:50%;color:#766a6c;font-size:12px;font-weight:550;letter-spacing:.015em;transform:translateX(-50%)}
    .dark .window-title{color:#b7a9a8}
    .titlebar-spacer{width:44px}
    .window-body{padding:8px;background:${config.colors.light.background}}
    .dark .window-body{background:${config.colors.dark.background}}
    .light{color-scheme:light}
    .dark{color-scheme:dark}
    .workstation{display:grid;grid-template-columns:1fr;gap:12px;align-items:start}
    .monitor-panels{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;align-items:start}
    .column{display:grid;gap:12px;align-content:start;min-width:0}
    .gallery{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin:var(--section-gap) 0}
    .full{margin:var(--section-gap) 0}
    .workstation .full{margin:0}
    picture,img{display:block;width:100%;height:auto}
    a{display:block}
    .buttons{display:grid;grid-template-columns:repeat(4,23%);justify-content:space-between;gap:0;margin:var(--section-gap) 0}
    .section-label{margin:12px 0 6px;color:${config.colors.light.secondary};font:7px "SFMono-Regular",Consolas,monospace;letter-spacing:.1em;text-align:center}
    .dark .section-label{color:${config.colors.dark.secondary}}
    .link-buttons{grid-template-columns:repeat(3,23%);justify-content:center;column-gap:4%;row-gap:12px}
    @media(max-width:700px){:root{--section-gap:10px}body{padding:12px}.desktop{width:100%}.preview{margin-bottom:16px}.window-body{padding:6px}.monitor-panels,.gallery{grid-template-columns:1fr;gap:10px}.buttons{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}}
  </style>
</head>
<body>
  <main class="desktop">
    ${themeSection('light')}
    ${themeSection('dark')}
  </main>
</body>
</html>
`;
}

async function removeStaleCards(cards) {
  const expected = new Set(cards.map((card) => card.path.split('/').at(-1)));
  for (const filename of await readdir(outputDir)) {
    if (filename.endsWith('.svg') && !expected.has(filename)) {
      const { unlink } = await import('node:fs/promises');
      await unlink(resolve(outputDir, filename));
    }
  }
}

function logoSvg(label, x, y, size, theme) {
  const key = normalize(logoAliases.get(normalize(label)) ?? label);
  const icon = logoIndex.get(key);
  const path = logoOverrides.get(key) ?? icon?.path;
  if (path) {
    return `<svg x="${x}" y="${y}" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true"><path fill="${theme.text}" d="${path}"/></svg>`;
  }
  const iconShape = normalize(label) === 'email'
    ? '<path d="M2 5h20v14H2zM2 6l10 8 10-8"/>'
    : normalize(label) === 'website'
      ? '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>'
      : '<path d="M4 4h16v16H4zM8 8h8M8 12h8M8 16h5"/>';
  return `<svg x="${x}" y="${y}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${theme.text}" stroke-width="1.8" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">${iconShape}</svg>`;
}

function pixelLetters(value) {
  const glyphs = {
    A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
    S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
    H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001']
  };
  const rows = Array.from({ length: 7 }, () => '');
  [...value].forEach((character, characterIndex) => {
    for (let row = 0; row < 7; row += 1) {
      rows[row] += `${glyphs[character][row]}${characterIndex === value.length - 1 ? '' : '0'}`;
    }
  });
  return rows;
}

function allocatePercentages(entries) {
  if (entries.length === 0) return [];
  const raw = entries.map((entry) => Number(entry.percentage) || 0);
  const total = raw.reduce((sum, value) => sum + value, 0);
  const exact = raw.map((value) => total === 0 ? 0 : (value / total) * 100);
  const result = exact.map(Math.floor);
  const remainderOrder = exact
    .map((value, index) => ({ index, fraction: value - result[index] }))
    .sort((left, right) => right.fraction - left.fraction);
  const remainder = 100 - result.reduce((sum, value) => sum + value, 0);
  for (let index = 0; index < remainder; index += 1) result[remainderOrder[index].index] += 1;
  return result;
}

function liveDataLabel(theme, tx, fetchedAt, width = 1280) {
  const date = String(fetchedAt).slice(0, 10);
  const labelWidth = 116;
  const x = Math.max(12, width - labelWidth - 12);
  return `<rect x="${x}" y="26" width="${labelWidth}" height="15" fill="${theme.background}" stroke="${theme.border}" stroke-width="1"/><text x="${x + labelWidth / 2}" y="36" text-anchor="middle" font-size="6.5" class="secondary">${tx(`LIVE / ${date}`)}</text>`;
}

function dateRange(start, end) {
  if (!start) return 'NO CURRENT STREAK';
  return start === end ? start : `${start} — ${end}`;
}

function incrementDate(date) {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}

function wrap(value, limit) {
  const words = String(value).split(/\s+/);
  const lines = [];
  let line = '';
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (line && next.length > limit) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function normalize(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]/g, '');
}

function escapeXml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function escapeHtml(value) {
  return escapeXml(value);
}

function decodeXml(value) {
  return value
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'");
}
