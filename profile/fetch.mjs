import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(await readFile(resolve(root, 'profile/config.json'), 'utf8'));
const token = process.env.GITHUB_TOKEN;
const now = new Date();
const today = now.toISOString().slice(0, 10);
const from = new Date(now);
from.setUTCDate(from.getUTCDate() - 364);
const fromDate = from.toISOString().slice(0, 10);

const output = token
  ? await fetchGraphQL()
  : await fetchPublicGitHub();

const outputPath = resolve(root, 'profile/data/github.json');
await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, `${JSON.stringify(output, null, 2)}\n`);
console.log(`Saved live GitHub data for ${config.username} to profile/data/github.json.`);

async function fetchGraphQL() {
  const challenge = config.projects.find((project) => project.name === 'AquaInSAR-CONRAD-Challenge');
  if (!challenge) throw new Error('The AquaInSAR-CONRAD-Challenge project is missing from profile/config.json.');
  const [challengeOwner, challengeName] = challenge.githubRepository.split('/');
  const query = `
    query ProfileData($login: String!, $from: DateTime!, $to: DateTime!, $challengeOwner: String!, $challengeName: String!) {
      user(login: $login) {
        login
        followers { totalCount }
        contributionsCollection(from: $from, to: $to) {
          totalCommitContributions
          contributionCalendar {
            totalContributions
            weeks {
              contributionDays { date contributionCount }
            }
          }
        }
        repositories(first: 100, ownerAffiliations: OWNER, privacy: PUBLIC, orderBy: { field: UPDATED_AT, direction: DESC }) {
          totalCount
          nodes {
            name
            url
            stargazerCount
            primaryLanguage { name }
            languages(first: 10, orderBy: { field: SIZE, direction: DESC }) {
              edges { size node { name } }
            }
          }
        }
        pullRequests(first: 1) { totalCount }
        issues(first: 1) { totalCount }
      }
      challenge: repository(owner: $challengeOwner, name: $challengeName) {
        name
        url
        primaryLanguage { name }
      }
    }
  `;
  const result = await requestJson('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      query,
      variables: {
        login: config.username,
        from: from.toISOString(),
        to: now.toISOString(),
        challengeOwner,
        challengeName
      }
    })
  });

  if (result.errors?.length) {
    throw new Error(`GitHub GraphQL query failed: ${result.errors.map((error) => error.message).join('; ')}`);
  }
  const user = result.data?.user;
  if (!user) throw new Error(`GitHub user "${config.username}" was not found.`);

  const repositories = user.repositories.nodes;
  const languages = collectLanguageSizes(repositories.map((repository) => repository.languages.edges.map(({ size, node }) => ({
    name: node.name,
    bytes: size
  }))));
  const projectLanguages = {};

  for (const project of config.projects) {
    const [owner, repositoryName] = repositoryParts(project);
    const repository = owner.toLowerCase() === config.username.toLowerCase()
      ? repositories.find((item) => item.name.toLowerCase() === repositoryName.toLowerCase())
      : null;
    const challengeRepository = result.data.challenge;
    const match = repository
      ?? (project.name === challenge?.name && challengeRepository?.name ? challengeRepository : null);
    projectLanguages[project.name] = {
      language: match?.primaryLanguage?.name ?? null,
      repositoryUrl: match?.url ?? null
    };
  }

  const calendar = user.contributionsCollection.contributionCalendar;
  return {
    fetchedAt: now.toISOString(),
    source: 'GitHub GraphQL',
    username: user.login,
    stats: {
      commits: user.contributionsCollection.totalCommitContributions,
      pullRequests: user.pullRequests.totalCount,
      issues: user.issues.totalCount,
      stars: repositories.reduce((total, repository) => total + repository.stargazerCount, 0),
      repos: user.repositories.totalCount,
      followers: user.followers.totalCount
    },
    contributions: {
      total: calendar.totalContributions,
      days: calendar.weeks.flatMap((week) => week.contributionDays)
    },
    languages,
    projects: projectLanguages
  };
}

async function fetchPublicGitHub() {
  console.log('GITHUB_TOKEN is not set; fetching available live public data from GitHub REST and contribution pages.');
  const apiHeaders = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'ashlovesnoodle-profile-cards'
  };
  const profileUrl = `https://api.github.com/users/${encodeURIComponent(config.username)}`;
  const [profile, repositories, commitSearch, pullRequestSearch, issueSearch, days] = await Promise.all([
    requestJson(profileUrl, { headers: apiHeaders }),
    listPublicRepositories(profileUrl, apiHeaders),
    searchGitHub('commits', `author:${config.username}`, apiHeaders),
    searchGitHub('issues', `author:${config.username} type:pr`, apiHeaders),
    searchGitHub('issues', `author:${config.username} type:issue`, apiHeaders),
    fetchContributionDays()
  ]);
  const languageResults = await mapConcurrent(repositories, 4, async (repository) => (
    requestJson(repository.languages_url, { headers: apiHeaders })
  ));
  const languages = collectLanguageSizes(languageResults.map((result) =>
    Object.entries(result).map(([name, bytes]) => ({ name, bytes }))
  ));

  const ownedRepositories = new Map(repositories.map((repository) => [
    repository.full_name.toLowerCase(),
    repository
  ]));
  const projectRepositories = await mapConcurrent(config.projects, 4, async (project) => {
    const [owner, name] = repositoryParts(project);
    const knownRepository = ownedRepositories.get(`${owner}/${name}`.toLowerCase());
    if (knownRepository) return [project.name, knownRepository];
    if (owner.toLowerCase() === config.username.toLowerCase()) return [project.name, null];
    try {
      return [project.name, await requestJson(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`, {
        headers: apiHeaders
      })];
    } catch (error) {
      if (error.status === 404) return [project.name, null];
      throw error;
    }
  });
  const projectData = Object.fromEntries(projectRepositories.map(([name, repository]) => [
    name,
    { language: repository?.language ?? null, repositoryUrl: repository?.html_url ?? null }
  ]));
  const inaccessibleProjects = projectRepositories.filter(([, repository]) => repository === null);
  if (inaccessibleProjects.length) {
    console.log(`GitHub returned no public repository metadata for ${inaccessibleProjects.map(([name]) => name).join(', ')}; using configured language labels for those project cards.`);
  }

  return {
    fetchedAt: now.toISOString(),
    source: 'GitHub public REST and contribution pages',
    username: profile.login,
    stats: {
      commits: commitSearch.total_count,
      pullRequests: pullRequestSearch.total_count,
      issues: issueSearch.total_count,
      stars: repositories.reduce((total, repository) => total + repository.stargazers_count, 0),
      repos: profile.public_repos,
      followers: profile.followers
    },
    contributions: {
      total: days.reduce((total, day) => total + day.contributionCount, 0),
      days
    },
    languages,
    projects: projectData
  };
}

async function listPublicRepositories(profileUrl, headers) {
  const repositories = [];
  for (let page = 1; ; page += 1) {
    const batch = await requestJson(`${profileUrl}/repos?type=owner&per_page=100&page=${page}`, { headers });
    repositories.push(...batch);
    if (batch.length < 100) return repositories;
  }
}

async function searchGitHub(resource, query, headers) {
  const search = new URLSearchParams({ q: query, per_page: '1' });
  const result = await requestJson(`https://api.github.com/search/${resource}?${search}`, { headers });
  if (result.incomplete_results) throw new Error(`GitHub search results for "${query}" were incomplete.`);
  return result;
}

async function fetchContributionDays() {
  const firstYear = Number(fromDate.slice(0, 4));
  const lastYear = Number(today.slice(0, 4));
  const years = Array.from({ length: lastYear - firstYear + 1 }, (_, index) => firstYear + index);
  const pages = await Promise.all(years.map(async (year) => {
    const url = `https://github.com/users/${encodeURIComponent(config.username)}/contributions?to=${year}-12-31`;
    const html = await requestText(url);
    return parseContributionPage(html, year);
  }));
  const days = pages.flat()
    .filter((day) => day.date >= fromDate && day.date <= today)
    .sort((left, right) => left.date.localeCompare(right.date));
  if (days.length < 350) {
    throw new Error(`GitHub returned only ${days.length} contribution days for ${fromDate} through ${today}.`);
  }
  return days;
}

function parseContributionPage(html, year) {
  const tooltips = new Map();
  for (const match of html.matchAll(/<tool-tip\b([^>]*)>([\s\S]*?)<\/tool-tip>/gi)) {
    const id = readAttribute(match[1], 'for');
    if (id) tooltips.set(id, decodeHtml(match[2].replace(/<[^>]*>/g, '').trim()));
  }

  const days = [];
  for (const match of html.matchAll(/<td\b(?=[^>]*class="ContributionCalendar-day")([^>]*)>/gi)) {
    const attributes = match[1];
    const date = readAttribute(attributes, 'data-date');
    const id = readAttribute(attributes, 'id');
    if (!date || !id || Number(date.slice(0, 4)) !== year) continue;

    const tooltip = tooltips.get(id);
    if (!tooltip) throw new Error(`GitHub contribution tooltip is missing for ${date}.`);
    const countMatch = tooltip.match(/^([\d,]+)\s+contributions?\b/i);
    const contributionCount = /no contributions/i.test(tooltip)
      ? 0
      : countMatch
        ? Number(countMatch[1].replaceAll(',', ''))
        : null;
    if (contributionCount === null || !Number.isFinite(contributionCount)) {
      throw new Error(`Could not read the GitHub contribution count for ${date}: "${tooltip}".`);
    }
    days.push({ date, contributionCount });
  }
  return days;
}

function collectLanguageSizes(repositoryLanguages) {
  const totals = new Map();
  for (const languages of repositoryLanguages) {
    for (const { name, bytes } of languages) {
      totals.set(name, (totals.get(name) ?? 0) + bytes);
    }
  }
  const totalBytes = [...totals.values()].reduce((total, bytes) => total + bytes, 0);
  return [...totals.entries()]
    .map(([name, bytes]) => ({
      name,
      bytes,
      percentage: totalBytes === 0 ? 0 : (bytes / totalBytes) * 100
    }))
    .sort((left, right) => right.bytes - left.bytes);
}

function repositoryParts(project) {
  const parts = project.githubRepository.split('/');
  return parts.length === 2 ? parts : [config.username, parts[0]];
}

async function mapConcurrent(items, concurrency, callback) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await callback(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      'User-Agent': 'ashlovesnoodle-profile-cards',
      ...options.headers,
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    signal: AbortSignal.timeout(30000)
  });
  if (!response.ok) {
    const error = new Error(`GitHub request failed (${response.status}) for ${url}: ${await response.text()}`);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

async function requestText(url) {
  const response = await fetch(url, {
    headers: { 'User-Agent': 'ashlovesnoodle-profile-cards' },
    signal: AbortSignal.timeout(30000)
  });
  if (!response.ok) {
    throw new Error(`GitHub contribution request failed (${response.status}) for ${url}: ${await response.text()}`);
  }
  return response.text();
}

function readAttribute(attributes, name) {
  return attributes.match(new RegExp(`\\b${name}="([^"]+)"`, 'i'))?.[1] ?? null;
}

function decodeHtml(value) {
  return value
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&nbsp;', ' ');
}
