import { useCallback, useEffect, useState } from "react";
import { useHostConnection, useIms, useMassActionContext } from "@adobe/aio-commerce-lib-admin-ui/web";
import { Button, ButtonGroup, Content, Heading, InlineAlert, ProgressCircle } from "@react-spectrum/s2";

import actionUrls from "../config.json";
import { fetchHistoryPage, resolveHistoryUrl, selectedCustomerId } from "#web/lib/history-client.js";

type HistoryItem = {
  attempt_id: string;
  status: string;
  capture_id: string | null;
  event_time: string | null;
  completed_at: string | null;
  error_category: string | null;
};

type LoadState = "loading" | "ready" | "error";

function formatTime(value: string | null) {
  return value ? new Date(value).toLocaleString() : "—";
}

/** Welcome delivery attempts for the one customer selected in the customer grid. */
export function DeliveryHistoryPage() {
  const ims = useIms();
  const selection = useMassActionContext();
  const host = useHostConnection();

  const customerId = selection.error ? null : selectedCustomerId(selection.data.selectedIds);
  const imsToken = ims.error ? null : ims.data.imsToken;
  const imsOrgId = ims.error ? null : ims.data.imsOrgId;
  const [items, setItems] = useState<HistoryItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [state, setState] = useState<LoadState>("loading");
  const [errorCode, setErrorCode] = useState<string | null>(null);

  const load = useCallback(async (cursor: string | null) => {
    if (!imsToken || !imsOrgId || !customerId) return;
    setState("loading");
    try {
      const page = await fetchHistoryPage({
        actionUrl: resolveHistoryUrl(actionUrls),
        imsToken,
        imsOrgId,
        customerId,
        cursor,
      });
      setItems((previous) => (cursor ? [...previous, ...page.items] : page.items) as HistoryItem[]);
      setNextCursor(page.next_cursor);
      setErrorCode(null);
      setState("ready");
    } catch (error) {
      setErrorCode(error instanceof Error ? error.message : "unknown_error");
      setState("error");
    }
  }, [imsToken, imsOrgId, customerId]);

  useEffect(() => {
    void load(null);
  }, [load]);

  const close = () => {
    if (!host.error) void host.actions.close();
  };

  if (!imsToken || !imsOrgId || !customerId) {
    return (
      <main>
        <InlineAlert variant="negative">
          <Heading>Cannot show delivery history</Heading>
          <Content>{!imsToken || !imsOrgId ? "Admin sign-in context is unavailable." : "Select exactly one customer."}</Content>
        </InlineAlert>
        <ButtonGroup>
          <Button variant="secondary" onPress={close}>Close</Button>
        </ButtonGroup>
      </main>
    );
  }

  return (
    <main>
      <Heading level={1}>Welcome delivery history</Heading>
      <p>Customer ID {customerId}</p>

      {state === "error" && (
        <InlineAlert variant="negative">
          <Heading>History could not be loaded</Heading>
          <Content>The delivery history service returned an error ({errorCode}). This is not an empty history.</Content>
        </InlineAlert>
      )}

      {state === "ready" && items.length === 0 && (
        <InlineAlert variant="informative">
          <Heading>No attempts yet</Heading>
          <Content>No welcome delivery has been attempted for this customer.</Content>
        </InlineAlert>
      )}

      {items.length > 0 && (
        <table>
          <thead>
            <tr>
              <th scope="col">Event time</th>
              <th scope="col">Status</th>
              <th scope="col">Capture ID</th>
              <th scope="col">Completed</th>
              <th scope="col">Error category</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.attempt_id}>
                <td>{formatTime(item.event_time)}</td>
                <td>{item.status}</td>
                <td>{item.capture_id ?? "—"}</td>
                <td>{formatTime(item.completed_at)}</td>
                <td>{item.error_category ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {state === "loading" && <ProgressCircle aria-label="Loading delivery history" isIndeterminate />}

      <ButtonGroup>
        {nextCursor && state === "ready" && (
          <Button variant="secondary" onPress={() => void load(nextCursor)}>Load older attempts</Button>
        )}
        {state === "error" && (
          <Button variant="secondary" onPress={() => void load(null)}>Retry</Button>
        )}
        <Button variant="accent" onPress={close}>Close</Button>
      </ButtonGroup>
    </main>
  );
}
