import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { useAtomMount, useAtomSubscribe } from "@effect/atom-react";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProjectListEntriesError, type ProjectEntry } from "@t3tools/contracts/project";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { useLayoutEffect, useState, useMemo } from "react";
import * as Atom from "effect/reactivity/Atom";
import { useMessages, msg } from "gt-react-native";

import { environmentCatalog } from "../../connection/catalog";

import { appAtomRegistry } from "../../state/atom-registry";
import { projectEnvironment } from "../../state/projects";
import { useDebouncedValue } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";

import {
  treeScope,
  type TreeAnchor,
  type TreeListings,
  type TreeViewState,
  type ViewerScope,
} from "./file-viewer-state";
import { fileViewerStore, useFileViewerReady, useTreeViewState } from "./file-viewer-store";

const isProjectListEntriesError = Schema.is(ProjectListEntriesError);

function createVisit(key: string) {
  return {
    key,
    requests: {
      active: true,
      refreshVersion: 0,
      pending: new Map<string, AbortController>(),
    },
    errors: new Map<string, string>(),
    validatedDirectories: new Set<string>(),
    loading: new Set<string>(),
    isRefreshing: false,
  };
}

function boundListings(
  listings: TreeListings,
  expanded: ReadonlySet<string>,
  preserveVisible: boolean,
) {
  const inactive = [...listings.entries.keys()].filter(
    (path) =>
      !preserveVisible ||
      !path
        .split("/")
        .every((_, index, parts) => expanded.has(parts.slice(0, index + 1).join("/"))),
  );
  if (inactive.length <= 64) return listings;
  const evicted = new Set(inactive.slice(0, -64));
  return {
    ...listings,
    entries: new Map([...listings.entries].filter(([path]) => !evicted.has(path))),
    completeDirectories: new Set(
      [...listings.completeDirectories].filter((path) => !evicted.has(path)),
    ),
    listingCompletedAt: new Map(
      [...listings.listingCompletedAt].filter(([path]) => !evicted.has(path)),
    ),
  };
}

function contradictsListing(path: string, parent: string, entries: ReadonlyArray<ProjectEntry>) {
  if (parent !== "" && !path.startsWith(`${parent}/`)) return false;
  const child = path.slice(parent === "" ? 0 : parent.length + 1).split("/")[0];
  const childPath = parent === "" ? child : `${parent}/${child}`;
  const entry = entries.find((item) => item.path === childPath);
  return !entry || (path !== childPath && entry.kind !== "directory");
}

const noSessionGeneration = Atom.make(0);

export function useFileTreeEntries(input: {
  readonly cwd: string | null;
  readonly environmentId: EnvironmentId | null;
  readonly enabled?: boolean;
  readonly selectedPath?: string | null;
  readonly selectionScope?: ViewerScope | null;
}) {
  const m = useMessages();
  const { cwd, environmentId } = input;
  const enabled = input.enabled !== false && cwd !== null && environmentId !== null;
  const scope = useMemo(
    () => (cwd !== null && environmentId !== null ? treeScope(environmentId, cwd) : null),
    [environmentId, cwd],
  );
  const ready = useFileViewerReady(enabled);
  const tree = useTreeViewState(scope);
  const { searchQuery } = tree;
  const searching = searchQuery.trim().length > 0;
  const query = searchQuery.trim().slice(0, 256);
  const debouncedQuery = useDebouncedValue(query, 200);
  const root = useEnvironmentQuery(
    enabled
      ? projectEnvironment.listEntries({ environmentId, input: { cwd, directoryPath: "" } })
      : null,
  );
  const { refresh: refreshRoot } = root;
  const search = useEnvironmentQuery(
    enabled && searching && debouncedQuery.length > 0
      ? projectEnvironment.searchEntries({
          environmentId,
          input: { cwd, query: debouncedQuery, limit: 200 },
        })
      : null,
  );
  const workspaceKey = scope?.key ?? "";
  const visitKey = enabled ? workspaceKey : "";
  const [savedVisit, setVisit] = useState(() => createVisit(visitKey));
  const visit = savedVisit.key === visitKey ? savedVisit : createVisit(visitKey);
  if (visit !== savedVisit) setVisit(visit);
  const { requests } = visit;
  const directories = tree.listings;
  const selectedPath = input.selectedPath ?? null;
  const updateTree = (update: (current: TreeViewState) => TreeViewState) =>
    fileViewerStore.updateTree(scope, update);
  const updateVisit = (update: (current: typeof visit) => typeof visit) =>
    setVisit((current) => (current.requests === requests ? update(current) : current));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- revalidates cached listings per visit and aborts requests when that visit ends
  useLayoutEffect(() => {
    if (!enabled) return;
    requests.active = true;
    refreshRoot();
    return () => {
      requests.active = false;
      requests.refreshVersion++;
      for (const controller of requests.pending.values()) controller.abort();
      requests.pending.clear();
      fileViewerStore.updateTree(scope, (current) => {
        const listings = boundListings(current.listings, current.expandedPaths, false);
        return listings === current.listings ? current : { ...current, listings };
      });
    };
  }, [enabled, requests, refreshRoot, scope]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records the workspace visit for LRU after hydration
  useLayoutEffect(() => {
    if (enabled && ready) fileViewerStore.updateTree(scope, (current) => current, true);
  }, [enabled, ready, scope]);
  const loadDirectory = (directoryPath: string, refresh = false) => {
    if (
      !requests.active ||
      !enabled ||
      !ready ||
      missingRoot ||
      cwd === null ||
      environmentId === null ||
      (!refresh &&
        visit.validatedDirectories.has(directoryPath) &&
        (directories.entries.has(directoryPath) || visit.errors.has(directoryPath))) ||
      requests.pending.has(directoryPath)
    ) {
      return;
    }
    const controller = new AbortController();
    requests.pending.set(directoryPath, controller);
    updateVisit((current) => {
      const errors = new Map(current.errors);
      errors.delete(directoryPath);
      return { ...current, errors, loading: new Set(current.loading).add(directoryPath) };
    });
    const atom = projectEnvironment.listEntries({ environmentId, input: { cwd, directoryPath } });
    appAtomRegistry.refresh(atom);
    return executeAtomQuery(appAtomRegistry, atom, {
      signal: controller.signal,
      reportFailure: false,
      reportDefect: false,
    }).then((result) => {
      if (controller.signal.aborted) return;
      requests.pending.delete(directoryPath);
      if (result._tag === "Success") {
        updateTree((current) => {
          const listings = current.listings;
          if (result.timestamp < (listings.listingCompletedAt.get(directoryPath) ?? -Infinity))
            return current;
          const entries = new Map(listings.entries);
          entries.delete(directoryPath);
          entries.set(
            directoryPath,
            result.value.entries.filter(
              (entry) =>
                entry.path.slice(0, Math.max(0, entry.path.lastIndexOf("/"))) === directoryPath,
            ),
          );
          const completeDirectories = new Set(listings.completeDirectories);
          if (result.value.truncated) completeDirectories.delete(directoryPath);
          else completeDirectories.add(directoryPath);
          return {
            ...current,
            listings: boundListings(
              {
                ...listings,
                entries,
                completeDirectories,
                discoveries: result.value.truncated
                  ? listings.discoveries
                  : new Map(
                      [...listings.discoveries].filter(
                        ([path]) => !contradictsListing(path, directoryPath, result.value.entries),
                      ),
                    ),
                listingCompletedAt: new Map(listings.listingCompletedAt).set(
                  directoryPath,
                  result.timestamp,
                ),
              },
              current.expandedPaths,
              true,
            ),
          };
        });
      }
      updateVisit((current) => {
        const loading = new Set(current.loading);
        loading.delete(directoryPath);
        const errors = new Map(current.errors);
        if (result._tag === "Failure") {
          const error = Cause.squash(result.cause);
          errors.set(
            directoryPath,
            error instanceof Error
              ? (errorDisplayMessage(error, m) ?? error.message)
              : m(msg("Files unavailable")),
          );
        }
        return {
          ...current,
          loading,
          errors,
          validatedDirectories: new Set(current.validatedDirectories).add(directoryPath),
        };
      });
    });
  };
  const missingRoot =
    isProjectListEntriesError(root.failure) && root.failure.failure === "workspace_root_not_found";
  const rootListing = root.successResult ?? directories.rootListing;
  const rootData = missingRoot ? null : (root.data ?? rootListing?.value ?? null);
  const { refresh: refreshSearch, data: searchData, successResult: searchResult } = search;
  const deleted = (path: string, directory = false) => {
    if (rootData === null) return missingRoot;
    const parts = path.split("/");
    for (let index = 0; index < parts.length; index++) {
      const parent = parts.slice(0, index).join("/");
      const listing = index === 0 ? rootData.entries : directories.entries.get(parent);
      const child = parts.slice(0, index + 1).join("/");
      const complete =
        index === 0 ? !rootData.truncated : directories.completeDirectories.has(parent);
      const entry = listing?.find((item) => item.path === child);
      if (complete && listing && !entry) {
        const listingCompletedAt =
          index === 0 && directories.rootListing !== rootListing
            ? rootListing?.timestamp
            : directories.listingCompletedAt.get(parent);
        // Cached queries keep their completion time across query switches.
        // Equal-millisecond responses cannot prove a path postdates the listing.
        const retained =
          !(index === 0 && directories.rootListing !== rootListing) &&
          [...directories.discoveries.keys()].some(
            (path) => path === child || path.startsWith(`${child}/`),
          );
        const discovered =
          retained ||
          (searching &&
            query === debouncedQuery &&
            searchResult !== null &&
            searchResult.timestamp > (listingCompletedAt ?? -Infinity) &&
            searchData?.entries.some(
              (item) => item.path === child || item.path.startsWith(`${child}/`),
            ));
        if (!discovered) return true;
      }
      if (entry && (directory || index < parts.length - 1) && entry.kind !== "directory")
        return true;
    }
    return false;
  };

  const errors = new Map([...visit.errors].filter(([path]) => !deleted(path, true)));
  const validatedDirectories = new Set(
    [...visit.validatedDirectories].filter((path) => !deleted(path, true)),
  );
  if (
    errors.size !== visit.errors.size ||
    validatedDirectories.size !== visit.validatedDirectories.size
  ) {
    setVisit({ ...visit, errors, validatedDirectories });
  }

  // A folder read fails at once while its environment is unreachable; read it again once a new
  // session is up rather than leaving the error until someone refreshes.
  const sessionGeneration =
    environmentId === null
      ? noSessionGeneration
      : environmentCatalog.sessionGenerationAtom(environmentId);
  // A listener alone does not compute the atom, so nothing would follow the connection.
  useAtomMount(sessionGeneration);
  useAtomSubscribe(sessionGeneration, () => {
    for (const path of visit.errors.keys()) void loadDirectory(path, true);
  });
  const snapshot = (() => {
    const merged = new Map(missingRoot ? [] : directories.discoveries);
    if (searching && !missingRoot) {
      for (const entry of searchData?.entries ?? []) merged.set(entry.path, entry);
    }
    const reachableDirectories = new Set<string>();
    const visit = (items: ReadonlyArray<ProjectEntry>) => {
      for (const entry of items) {
        merged.set(entry.path, entry);
        if (entry.kind === "directory") {
          reachableDirectories.add(entry.path);
          visit(directories.entries.get(entry.path) ?? []);
        }
      }
    };
    if (!missingRoot) {
      const discoveries = new Map(directories.discoveries);
      // Search can return only leaves; their inferred parents still own loaded children.
      for (const entry of directories.discoveries.values()) {
        const parts = entry.path.split("/");
        for (let index = 1; index < parts.length; index++) {
          const path = parts.slice(0, index).join("/");
          if (!discoveries.has(path)) discoveries.set(path, { kind: "directory", path });
        }
      }
      visit([...discoveries.values()]);
    }
    visit((rootData?.entries ?? []).filter((entry) => !entry.path.includes("/")));
    return {
      entries: [...merged.values()],
      reachableDirectories,
      searchResultPaths:
        searching && !missingRoot
          ? new Set((searchData?.entries ?? []).map((entry) => entry.path))
          : null,
    };
  })();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reconciles shared listings and expansion when the server confirms paths disappeared
  useLayoutEffect(() => {
    if (!enabled || !ready) return;
    if (missingRoot) {
      fileViewerStore.updateTree(scope, (current) => {
        const listings = current.listings;
        if (
          !listings.rootListing &&
          listings.entries.size === 0 &&
          listings.discoveries.size === 0 &&
          current.expandedPaths.size === 0 &&
          current.anchor === null
        )
          return current;
        return {
          ...current,
          expandedPaths: new Set(),
          anchor: null,
          listings: {
            entries: new Map(),
            completeDirectories: new Set(),
            listingCompletedAt: new Map(),
            discoveries: new Map(),
            rootListing: null,
          },
        };
      });
      return;
    }
    if (!rootData) return;
    const reconciled = (() => {
      const current = directories;
      const discoveries = new Map(current.discoveries);
      if (current.rootListing !== rootListing && !rootData.truncated) {
        for (const path of discoveries.keys()) {
          if (contradictsListing(path, "", rootData.entries)) discoveries.delete(path);
        }
      }
      const expandedPaths = [...tree.expandedPaths].filter((path) => !deleted(path, true));
      const ownedPaths = [...current.entries.keys(), ...expandedPaths, selectedPath];
      for (const path of discoveries.keys()) {
        if (!ownedPaths.some((owned) => owned === path || owned?.startsWith(`${path}/`)))
          discoveries.delete(path);
      }
      if (searching && query === debouncedQuery && searchResult !== null) {
        for (const entry of searchData?.entries ?? []) {
          if (
            ownedPaths.some((path) => path === entry.path || path?.startsWith(`${entry.path}/`)) &&
            !deleted(entry.path, entry.kind === "directory")
          )
            discoveries.set(entry.path, entry);
        }
      }
      const entries = new Map([...current.entries].filter(([path]) => !deleted(path, true)));
      if (
        entries.size === current.entries.size &&
        current.rootListing === rootListing &&
        discoveries.size === current.discoveries.size &&
        [...discoveries].every(([path, entry]) => current.discoveries.get(path) === entry)
      )
        return current;
      const completeDirectories = new Set(
        [...current.completeDirectories].filter((path) => entries.has(path)),
      );
      return {
        ...current,
        rootListing,
        discoveries,
        listingCompletedAt: new Map(
          [...current.listingCompletedAt].filter(([path]) => path === "" || entries.has(path)),
        ).set(
          "",
          current.rootListing === rootListing
            ? (current.listingCompletedAt.get("") ?? -Infinity)
            : (rootListing?.timestamp ?? -Infinity),
        ),
        entries,
        completeDirectories,
      };
    })();
    const remainingExpanded = [...tree.expandedPaths].filter((path) => !deleted(path, true));
    const anchor = tree.anchor && deleted(tree.anchor.path) ? null : tree.anchor;
    fileViewerStore.updateTree(scope, (current) => {
      if (
        current !== tree ||
        (reconciled === directories &&
          remainingExpanded.length === tree.expandedPaths.size &&
          anchor === tree.anchor)
      )
        return current;
      return {
        ...current,
        listings: reconciled,
        expandedPaths:
          remainingExpanded.length === tree.expandedPaths.size
            ? tree.expandedPaths
            : new Set(remainingExpanded),
        anchor,
      };
    });
  }, [
    enabled,
    ready,
    missingRoot,
    rootData,
    rootListing,
    directories,
    tree,
    scope,
    selectedPath,
    searching,
    query,
    debouncedQuery,
    searchResult,
    searchData,
    deleted,
  ]);

  const refresh = () => {
    if (!requests.active) return Promise.resolve();
    refreshRoot();
    if (searching && !missingRoot) refreshSearch();
    const paths = new Set(
      [...directories.entries.keys(), ...visit.errors.keys(), ...visit.loading].filter((path) =>
        snapshot.reachableDirectories.has(path),
      ),
    );
    for (const controller of requests.pending.values()) controller.abort();
    requests.pending.clear();
    const version = ++requests.refreshVersion;
    updateVisit((current) => ({
      ...current,
      errors: new Map(),
      loading: new Set(),
      isRefreshing: true,
    }));
    const remaining = paths.values();
    const worker = async () => {
      while (requests.active && version === requests.refreshVersion) {
        const next = remaining.next();
        if (next.done) return;
        await loadDirectory(next.value, true);
      }
    };
    const queries =
      cwd !== null && environmentId !== null
        ? [
            projectEnvironment.listEntries({ environmentId, input: { cwd, directoryPath: "" } }),
            ...(searching && !missingRoot
              ? [
                  projectEnvironment.searchEntries({
                    environmentId,
                    input: { cwd, query: debouncedQuery, limit: 200 },
                  }),
                ]
              : []),
          ]
        : [];
    const work = [
      ...queries.map((atom) =>
        executeAtomQuery(appAtomRegistry, atom, { reportFailure: false, reportDefect: false }),
      ),
      ...Array.from({ length: Math.min(4, paths.size) }, () => worker()),
    ];
    return Promise.all(work).finally(() => {
      if (version === requests.refreshVersion) {
        updateVisit((current) => ({ ...current, isRefreshing: false }));
      }
    });
  };

  const revealSelection = (path: string | null) => {
    if (!ready || !enabled || scope === null || missingRoot) return;
    const parts = path?.split("/") ?? [];
    const parents = parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join("/"));
    fileViewerStore.revealTreeSelection(
      scope,
      input.selectionScope ?? null,
      path,
      parents,
      (ancestor) =>
        snapshot.entries.some(
          (entry) => (entry.kind === "directory" && entry.path === ancestor) || entry.path === path,
        ),
    );
  };

  return {
    revealSelection,
    ready,
    anchor: tree.anchor,
    onAnchorChange: (anchor: TreeAnchor) =>
      updateTree((current) => {
        if (
          current.anchor !== null &&
          current.anchor.path === anchor.path &&
          current.anchor.offset === anchor.offset
        )
          return current;
        return { ...current, anchor };
      }),
    searchQuery,
    setSearchQuery: (searchQuery: string) =>
      updateTree((current) =>
        current.searchQuery === searchQuery ? current : { ...current, searchQuery },
      ),
    expandedPaths: tree.expandedPaths,
    setExpandedPaths: (update: (current: ReadonlySet<string>) => ReadonlySet<string>) =>
      updateTree((current) => {
        const expandedPaths = update(current.expandedPaths);
        return expandedPaths === current.expandedPaths ? current : { ...current, expandedPaths };
      }),
    entries: snapshot.entries,
    searchResultPaths: snapshot.searchResultPaths,
    isRefreshing: visit.isRefreshing,
    error:
      root.error ??
      (searching ? search.error : null) ??
      [...visit.errors].find(([path]) => snapshot.reachableDirectories.has(path))?.[1] ??
      null,
    isPending:
      !missingRoot &&
      (root.isPending ||
        visit.loading.size > 0 ||
        [...tree.expandedPaths].some(
          (path) =>
            snapshot.reachableDirectories.has(path) &&
            !directories.entries.has(path) &&
            !visit.validatedDirectories.has(path),
        ) ||
        (searching && (query !== debouncedQuery || search.isPending))),
    searchTruncated: !missingRoot && searching && (search.data?.truncated ?? false),
    loadedDirectories: new Set(directories.entries.keys()),
    loadingDirectories: visit.loading,
    loadDirectory: (path: string, retry = false) =>
      loadDirectory(path, retry && visit.errors.has(path)),
    refresh,
  };
}
