const { createPrivateKey, sign } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");

const API = "https://api.appstoreconnect.apple.com";
const ASSIGNMENT_RETRY_DELAYS_MS = [15_000, 30_000, 60_000, 120_000];

function makeRequest({ ASC_API_KEY_ID: kid, ASC_API_ISSUER_ID: iss, ASC_API_PRIVATE_KEY: pem }) {
  if (!kid || !iss || !pem) throw new Error("Set the App Store Connect secrets in testflight.");
  const key = createPrivateKey(pem);
  const header = Buffer.from(JSON.stringify({ alg: "ES256", kid, typ: "JWT" })).toString(
    "base64url",
  );

  return async (path, { query, body } = {}) => {
    const url = new URL(path, API);
    url.search = new URLSearchParams(query);
    const iat = Math.floor(Date.now() / 1000);
    const claims = { iss, iat, exp: iat + 300, aud: "appstoreconnect-v1" };
    const input = `${header}.${Buffer.from(JSON.stringify(claims)).toString("base64url")}`;
    const signature = sign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" });
    const response = await fetch(url, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${input}.${signature.toString("base64url")}`,
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 204) return;
    const result = await response.json().catch(() => null);
    if (!response.ok) {
      const errors = Array.isArray(result?.errors) ? result.errors : [];
      const detail = errors.map(({ code, detail }) => `${code}: ${detail}`).join("; ");
      const error = new Error(
        `App Store Connect ${response.status} ${path}${detail ? ` — ${detail}` : ""}`,
      );
      throw Object.assign(error, { status: response.status, errors });
    }
    return result;
  };
}

async function distributeBuild({ request, appId, groupName, build, wait = delay }) {
  if (!/^\d+(\.\d+){0,2}\+\d+(\.\d+){0,2}$/.test(build ?? "")) {
    throw new Error("Expected an iOS version and build number such as 2.4.0+24.");
  }
  const [version, buildNumber] = build.split("+");
  const { data: groups } = await request("/v1/betaGroups", {
    query: {
      "filter[app]": appId,
      "filter[name]": groupName,
      "filter[isInternalGroup]": "true",
      "fields[betaGroups]": "name,isInternalGroup,hasAccessToAllBuilds",
      limit: "2",
    },
  });
  const matches = groups.filter(
    ({ attributes }) => attributes.name === groupName && attributes.isInternalGroup,
  );
  if (matches.length !== 1) throw new Error(`Expected one internal group named ${groupName}.`);
  const [group] = matches;

  const buildQuery = {
    "filter[app]": appId,
    "filter[preReleaseVersion.platform]": "IOS",
    "filter[preReleaseVersion.version]": version,
    "filter[version]": buildNumber,
    "fields[builds]": "version,processingState,expired",
    limit: "2",
  };
  for (let attempt = 0; attempt < 80; attempt++) {
    const { data } = await request("/v1/builds", { query: buildQuery });
    if (data.length > 1) throw new Error(`More than one iOS build matched ${build}.`);
    const [item] = data;
    const state = item?.attributes.processingState;
    if (item?.attributes.expired || state === "FAILED" || state === "INVALID") {
      throw new Error(
        `iOS ${build} cannot be distributed (${item.attributes.expired ? "expired" : state}).`,
      );
    }
    if (state === "VALID") {
      if (group.attributes.hasAccessToAllBuilds) {
        return `${groupName} already receives all builds, including iOS ${build}.`;
      }
      const assignmentPath = `/v1/betaGroups/${encodeURIComponent(group.id)}/relationships/builds`;
      const assignmentQuery = { ...buildQuery, "filter[betaGroups]": group.id };
      for (let retry = 0; ; retry++) {
        const { data: assigned } = await request("/v1/builds", { query: assignmentQuery });
        if (assigned.some(({ id }) => id === item.id)) {
          return `iOS ${build} is already assigned to ${groupName}.`;
        }
        try {
          await request(assignmentPath, { body: { data: [{ type: "builds", id: item.id }] } });
          return `Added iOS ${build} to ${groupName}.`;
        } catch (error) {
          const retryDelay = ASSIGNMENT_RETRY_DELAYS_MS[retry];
          // A newly processed build can be visible in reads before the assignment endpoint sees it.
          const buildNotFound =
            error.status === 404 &&
            error.errors?.some(
              ({ code, detail }) =>
                code === "NOT_FOUND" && detail?.includes(`type 'builds' with id '${item.id}'`),
            );
          if (!buildNotFound || retryDelay === undefined) throw error;
          console.log(
            `App Store Connect cannot assign iOS ${build} yet. Retrying in ${retryDelay / 1000}s.`,
          );
          await wait(retryDelay);
        }
      }
    }
    if (attempt === 0) console.log(`Waiting for App Store Connect to process iOS ${build}.`);
    await wait(15_000);
  }
  throw new Error(
    `iOS ${build} is still processing or not visible. Retry with existing_build=${build}.`,
  );
}

if (require.main === module) {
  Promise.resolve()
    .then(() => {
      const { ascAppId, groups } = require("../../apps/mobile/eas.json").submit[
        "overkite-testflight"
      ].ios;
      if (!ascAppId || groups?.length !== 1)
        throw new Error("Expected one Overkite TestFlight group in eas.json.");
      return distributeBuild({
        request: makeRequest(process.env),
        appId: ascAppId,
        groupName: groups[0],
        build: process.argv[2],
      });
    })
    .then(console.log)
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}

module.exports = { distributeBuild };
