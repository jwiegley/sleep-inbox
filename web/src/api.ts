// The gateway over fetch. Every request carries the mark no cross-site request can send; every path is relative
// to the page, so the page works wherever it is served. No call rejects.
import type { Api, HostsAnswer, Snapshot, SnapshotAnswer, VoteAnswer, VoteBody } from "./core/types";

const MARK = { "X-Sleep-Inbox": "1" };

function path(host: string, what: string): string {
  return "api/v1/hosts/" + encodeURIComponent(host) + "/" + what;
}

export const httpApi: Api = {
  async hosts(): Promise<HostsAnswer | null> {
    try {
      const answer = await fetch("api/v1/hosts", { headers: MARK, cache: "no-store" });
      return answer.ok ? ((await answer.json()) as HostsAnswer) : null;
    } catch {
      return null;
    }
  },

  async snapshot(host: string, etag: string | null): Promise<SnapshotAnswer> {
    try {
      const headers: Record<string, string> = { ...MARK };
      if (etag !== null) headers["If-None-Match"] = '"' + etag + '"';
      const answer = await fetch(path(host, "snapshot"), { headers, cache: "no-store" });
      if (answer.status === 304) return { kind: "same" };
      if (!answer.ok) return { kind: "unreachable" };
      return { kind: "new", snapshot: (await answer.json()) as Snapshot };
    } catch {
      return { kind: "unreachable" };
    }
  },

  async vote(host: string, body: VoteBody): Promise<VoteAnswer | null> {
    try {
      const answer = await fetch(path(host, "votes"), {
        method: "POST", headers: { ...MARK, "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store",
      });
      return answer.ok ? ((await answer.json()) as VoteAnswer) : null;
    } catch {
      return null;
    }
  },
};
