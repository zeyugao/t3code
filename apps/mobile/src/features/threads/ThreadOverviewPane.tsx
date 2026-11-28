import { StackActions, useIsFocused, useNavigation } from "@react-navigation/native";
import {
  deriveLatestContextWindowSnapshot,
  latestProviderTurnTokenUsage,
} from "@t3tools/client-runtime/state/context-window";
import { threadDiscoveredServers } from "@t3tools/client-runtime/state/preview";
import { AuthOrchestrationReadScope, AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { formatTokens } from "@t3tools/shared/usageFormat";
import { useGT } from "gt-react-native";
import { use } from "react";
import { View } from "react-native";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { ListRow } from "../../components/ui/ListRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SheetPane } from "../../components/ui/SheetPane";
import { useEnvironmentPreviewTunnelOff } from "../../state/entities";
import { previewEnvironment } from "../../state/preview";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useQuietThreadStructure } from "../../state/use-thread-detail";
import { useOpenLocalPreview } from "../browser/useOpenLocalPreview";
import { useWorkspacePaneState } from "../layout/AdaptiveWorkspaceLayout";
import { InspectorSheetContext } from "../layout/workspace-inspector-sheet";
import { useThreadAgentRelationships } from "./use-thread-agent-relationships";

export function ThreadOverviewPane(props: {
  readonly threadRef: ScopedThreadRef;
  readonly active: boolean;
}) {
  const gt = useGT();
  const focused = useIsFocused();
  const navigation = useNavigation();
  const openPreview = useOpenLocalPreview();
  const closeSheet = use(InspectorSheetContext);
  const { panes } = useWorkspacePaneState();
  const { environmentId, threadId } = props.threadRef;
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canUseTunnel = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const tunnelOff = useEnvironmentPreviewTunnelOff(environmentId);
  const visible =
    canRead && focused && props.active && (closeSheet !== null || panes.auxiliaryPaneVisible);
  const { active: activeAgents, previous: previousAgents } = useThreadAgentRelationships(
    visible ? props.threadRef : null,
    true,
  );
  const agentCount = activeAgents.length + previousAgents.length;
  const discovery = useEnvironmentQuery(
    visible ? previewEnvironment.discoveredServers({ environmentId, input: {} }) : null,
  );
  const servers = threadDiscoveredServers(discovery.data?.servers ?? [], threadId);
  const projection = useQuietThreadStructure(props.threadRef)?.projection;
  const providerThread = projection?.providerThreads.find(
    (provider) => provider.id === projection.thread.activeProviderThreadId,
  );
  const contextWindow = projection
    ? deriveLatestContextWindowSnapshot(
        projection.visibleTurnItems,
        latestProviderTurnTokenUsage(projection.providerTurns, projection, providerThread),
        providerThread,
      )
    : null;
  const canOpenServer = canUseTunnel && !tunnelOff;
  const openServer = (url: string) => {
    const preview = () => openPreview(props.threadRef, url);
    if (closeSheet) closeSheet(preview);
    else preview();
  };

  const openAgents = () => {
    const show = () =>
      navigation.dispatch(StackActions.push("ThreadAgents", { environmentId, threadId }));
    if (closeSheet) closeSheet(show);
    else show();
  };

  return (
    <SheetPane>
      <AppBar title={gt`Thread details`} />
      <ScreenContent insetHorizontal>
        <ScreenScrollView
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="gap-4 px-4 pt-4 pb-6"
        >
          {servers.length > 0 ? (
            <ListSection title={gt`Servers`}>
              {servers.map((server) => {
                const row = {
                  icon: "globe" as const,
                  label: `localhost:${server.port}`,
                  description: server.processName ?? undefined,
                };
                const key = `${server.pid}:${server.port}`;
                return canOpenServer ? (
                  <ListRow key={key} {...row} onPress={() => openServer(server.url)} />
                ) : (
                  <ListRowLayout key={key} {...row} />
                );
              })}
            </ListSection>
          ) : null}
          {agentCount > 0 ? (
            <ListSection>
              <ListRow
                icon="person.2"
                label={gt`Agents`}
                detail={String(agentCount)}
                onPress={openAgents}
              />
            </ListSection>
          ) : null}
          {contextWindow !== null ? (
            <ListSection>
              <ListRowLayout
                label={gt`Context window`}
                detail={
                  contextWindow.maxTokens == null
                    ? gt`${{ used: formatTokens(contextWindow.usedTokens) }} tokens`
                    : `${formatTokens(contextWindow.usedTokens)} / ${formatTokens(contextWindow.maxTokens)}`
                }
                meta={
                  contextWindow.usedPercentage === null ? null : (
                    <View
                      accessibilityRole="progressbar"
                      accessibilityLabel={gt`Context window`}
                      accessibilityValue={{
                        min: 0,
                        max: 100,
                        now: Math.round(contextWindow.usedPercentage),
                      }}
                      className="mt-1 h-1.5 overflow-hidden rounded-full bg-subtle-strong"
                    >
                      <View
                        style={{ width: `${contextWindow.usedPercentage}%` }}
                        className="h-full rounded-full bg-foreground-muted"
                      />
                    </View>
                  )
                }
              />
            </ListSection>
          ) : null}
          {servers.length === 0 && contextWindow === null && agentCount === 0 ? (
            <Text className="text-sm text-foreground-muted">
              {gt`No thread details available.`}
            </Text>
          ) : null}
        </ScreenScrollView>
      </ScreenContent>
    </SheetPane>
  );
}
