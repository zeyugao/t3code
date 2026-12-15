const assert = require("node:assert/strict");
const test = require("node:test");
const { distributeBuild } = require("./overkite-testflight.cjs");

const group = {
  id: "internal-id",
  attributes: { name: "Internal Testers", isInternalGroup: true, hasAccessToAllBuilds: false },
};
const validBuild = { id: "build-24", attributes: { version: "24", processingState: "VALID" } };
const options = { appId: "6839561626", groupName: "Internal Testers", build: "2.4.0+24" };
const missingBuild = Object.assign(new Error("Build not found when assigning to group"), {
  status: 404,
  errors: [
    {
      code: "NOT_FOUND",
      detail: `There is no resource of type 'builds' with id '${validBuild.id}'`,
    },
  ],
});
const assignment = {
  path: "/v1/betaGroups/internal-id/relationships/builds",
  body: { data: [{ type: "builds", id: validBuild.id }] },
};

test("waits for the exact iOS build and retries assignment while its build ID is unavailable", async () => {
  const waits = [];
  const assignments = [];
  let membershipChecks = 0;
  const result = await distributeBuild({
    ...options,
    wait: async (milliseconds) => {
      waits.push(milliseconds);
    },
    request: async (path, { query, body } = {}) => {
      if (body) {
        assignments.push({ path, body });
        if (assignments.length <= 2) throw missingBuild;
        return;
      }
      assert.equal(query["filter[app]"], options.appId);
      if (path === "/v1/betaGroups") {
        assert.equal(query["filter[name]"], options.groupName);
        assert.equal(query["filter[isInternalGroup]"], "true");
        return { data: [group] };
      }
      assert.equal(path, "/v1/builds");
      assert.equal(query["filter[preReleaseVersion.platform]"], "IOS");
      assert.equal(query["filter[preReleaseVersion.version]"], "2.4.0");
      assert.equal(query["filter[version]"], "24");
      if (query["filter[betaGroups]"]) {
        assert.equal(query["filter[betaGroups]"], group.id);
        membershipChecks++;
        return { data: [] };
      }
      return { data: waits.length === 0 ? [] : [validBuild] };
    },
  });
  assert.deepEqual(waits, [15_000, 15_000, 30_000]);
  assert.equal(result, "Added iOS 2.4.0+24 to Internal Testers.");
  assert.equal(membershipChecks, 3);
  assert.deepEqual(assignments, [assignment, assignment, assignment]);
});

test("shares one hour across processing, requests and assignment with a five minute backoff cap", async () => {
  let elapsed = 0;
  const waits = [];
  let attempts = 0;
  await assert.rejects(
    distributeBuild({
      ...options,
      now: () => elapsed,
      wait: async (ms) => {
        waits.push(ms);
        elapsed += ms;
      },
      request: async (path, { query, body, timeout }) => {
        assert.ok(elapsed < 3_600_000);
        if (path === "/v1/betaGroups") return { data: [group] };
        if (body) {
          attempts++;
          if (attempts === 1) elapsed += 1_000;
          throw missingBuild;
        }
        if (query["filter[betaGroups]"]) return { data: [] };
        // The build is still processing after the old 20-minute limit.
        assert.equal(timeout, 30_000);
        return { data: elapsed < 21 * 60_000 ? [] : [validBuild] };
      },
    }),
    /existing_build=2.4.0\+24/,
  );
  assert.equal(elapsed, 3_600_000);
  assert.deepEqual(waits.slice(-attempts), [
    15_000,
    30_000,
    60_000,
    120_000,
    240_000,
    ...Array(6).fill(300_000),
    74_000,
  ]);
});

test("fails immediately when the beta group is missing from the assignment endpoint", async () => {
  const error = Object.assign(new Error("Beta group not found"), {
    status: 404,
    errors: [
      {
        code: "NOT_FOUND",
        detail: `There is no resource of type 'betaGroups' with id '${group.id}'`,
      },
    ],
  });
  await assert.rejects(
    distributeBuild({
      ...options,
      wait: () => assert.fail("unexpected retry"),
      request: async (path, { query, body }) => {
        if (body) throw error;
        if (path === "/v1/betaGroups") return { data: [group] };
        return { data: query["filter[betaGroups]"] ? [] : [validBuild] };
      },
    }),
    (cause) => cause === error,
  );
});

test("a repeated distribution leaves an already assigned build alone", async () => {
  const result = await distributeBuild({
    ...options,
    request: async (path, { body } = {}) => {
      assert.equal(body, undefined);
      return { data: path === "/v1/betaGroups" ? [group] : [validBuild] };
    },
  });
  assert.equal(result, "iOS 2.4.0+24 is already assigned to Internal Testers.");
});

test("refuses an external group with the same name", async () => {
  await assert.rejects(
    distributeBuild({
      ...options,
      request: async (path) => {
        assert.equal(path, "/v1/betaGroups");
        return {
          data: [{ ...group, attributes: { ...group.attributes, isInternalGroup: false } }],
        };
      },
    }),
    /Expected one internal group/,
  );
});
