import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { ApiError, api } from "./client";
import type { JobStatus, JobView } from "./types";

export const useConfig = () => useQuery({ queryKey: ["config"], queryFn: api.config, staleTime: 60_000, retry: 1 });
export const useSellers = () => useQuery({ queryKey: ["sellers"], queryFn: api.sellers, refetchInterval: 30_000 });
export const useStats = () => useQuery({ queryKey: ["stats"], queryFn: api.stats, refetchInterval: 10_000 });
export const useJobs = () => useQuery({ queryKey: ["jobs"], queryFn: api.jobs, refetchInterval: 4_000 });
export const useTreasury = () => useQuery({ queryKey: ["treasury"], queryFn: api.treasury, refetchInterval: 15_000 });

/** Paper mode says so in its setup warnings; used only to explain who may sign. */
export function usePaperMode(): boolean {
  const { data } = useConfig();
  return Boolean(data?.jury.warnings.some((w) => w.startsWith("paper mode")));
}

const FINAL: JobStatus[] = ["completed", "failed", "cancelled"];

export const isFinal = (job: JobView) => FINAL.includes(job.status);

/** Nothing more will change: the job is over and no seller fees are waiting in escrow. */
const settledForGood = (job: JobView) => isFinal(job) && (!job.settlement || job.settlement.status !== "waiting");

/**
 * One job, live. Listens to the server-sent events (the whole job on every
 * change) for as long as the page is open, so the last receipts and a later
 * escrow settlement still arrive. Falls back to polling every 1.5 s if the
 * stream fails; polling a finished job slows down, and stops a few polls
 * after nothing more can change.
 */
export function useJobStream(id: string, initial?: JobView) {
  const [job, setJobState] = useState<JobView | undefined>(initial?.id === id ? initial : undefined);
  const [error, setError] = useState<ApiError | undefined>();

  // Never step back to an older view: the stream and POST answers can cross.
  const setJob = useCallback((next: JobView) => {
    setJobState((prev) => (!prev || prev.id !== next.id || next.updatedAt >= prev.updatedAt ? next : prev));
    setError(undefined);
  }, []);

  useEffect(() => {
    let closed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stream: EventSource | undefined;
    let trailing = 3; // polls after the job is settled for good, for the last audit messages

    const poll = async () => {
      try {
        const j = await api.job(id);
        if (closed) return;
        setJob(j);
        if (settledForGood(j) && trailing-- <= 0) return;
        timer = setTimeout(poll, !isFinal(j) ? 1_500 : settledForGood(j) ? 2_000 : 10_000);
      } catch (err) {
        if (closed) return;
        const e = err instanceof ApiError ? err : new ApiError(0, String(err));
        setError(e);
        if (e.status !== 404) timer = setTimeout(poll, 3_000);
      }
    };

    if (typeof EventSource === "undefined") {
      void poll();
    } else {
      stream = new EventSource(api.eventsUrl(id));
      stream.onmessage = (e) => {
        try {
          setJob(JSON.parse(e.data as string) as JobView);
        } catch {
          /* a malformed event; the next one carries the whole job again */
        }
      };
      stream.onerror = () => {
        stream?.close();
        stream = undefined;
        if (!closed) void poll();
      };
    }

    return () => {
      closed = true;
      stream?.close();
      if (timer) clearTimeout(timer);
    };
  }, [id, setJob]);

  return { job, error, setJob };
}
