import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, request } from "../../lib/api";
import { Banner, Button, ErrorState, Icon, KeyValue, PageHeading, Panel, buttonClass } from "../../design";
import { CandidatePage, ConfirmDialog } from "./parts";
import { cardRows, useMyStatus, useSessionToken, type MyApplication } from "./data";
import { putWithProgress } from "./http";

const MAX_BYTES = 200 * 1024;

function problem(file: File): string | null {
  if (file.type !== "image/png" && file.type !== "image/jpeg") return "Use a PNG or JPEG photo. Other file types are not accepted.";
  if (file.size > MAX_BYTES) return `This photo is ${Math.ceil(file.size / 1024)} KB. The limit is 200 KB. Save it at a smaller size and choose it again.`;
  if (file.size === 0) return "This file is empty. Choose another photo.";
  return null;
}

export function PhotoPage() {
  const token = useSessionToken();
  const qc = useQueryClient();
  const status = useMyStatus();
  const app = useQuery({
    queryKey: ["me", "application"],
    queryFn: ({ signal }) => request<MyApplication>("registration", "/me/application", { signal }),
    retry: false,
  });
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | undefined>();
  const [confirm, setConfirm] = useState(false);
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    if (!file) return setPreview(null);
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const upload = useMutation({
    mutationFn: (f: File) => putWithProgress<{ photoVersion: number }>("registration", "/me/photo", f, token, setProgress),
    onSuccess: () => {
      setConfirm(false);
      void qc.invalidateQueries({ queryKey: ["me"] });
    },
    onError: () => setConfirm(false),
  });

  const current = cardRows(status.data?.timeline ?? []).find((c) => c.status === "ready");
  const err = upload.error instanceof ApiError ? upload.error : null;
  const done = upload.data;

  const choose = (f: File | undefined) => {
    upload.reset();
    setProgress(0);
    if (!f) {
      setFile(null);
      setFileError(undefined);
      return;
    }
    const p = problem(f);
    setFileError(p ?? undefined);
    setFile(p ? null : f);
  };

  return (
    <CandidatePage narrow>
      <PageHeading
        eyebrow="Candidate record"
        title="Update your photo"
        documentTitle="Photo"
        lead="Your photo is printed on your admit card. Replacing it issues a new card."
      />

      {done ? (
        <Banner tone="success" title={`Photo updated to version ${done.photoVersion}.`} role="status">
          <p>A new admit card is being generated and is placed first in the queue.</p>
          <p>
            <Link to="/me/admit-card" className={buttonClass("secondary", true)}>
              Go to admit card
            </Link>
          </p>
        </Banner>
      ) : (
        <Banner tone="warning" title="Changing your photo replaces your admit card.">
          {current
            ? `Your current card (version ${current.version}) stops being valid at once and a new one is generated first in the queue.`
            : "Any card already issued to you stops being valid at once and a new one is generated first in the queue."}
        </Banner>
      )}

      <Panel title="Choose a new photo">
        <div className="uploads-preview">
          <div className="photo-frame">{preview ? <img src={preview} alt="Your new photo preview" /> : <Icon name="search" size={32} />}</div>
          <div className="stack" style={{ flex: 1, minWidth: 220 }}>
            <div className="field">
              <label htmlFor="photo-file" className="field-label">
                Photo file <span className="field-req">(required)</span>
              </label>
              <p className="field-hint" id="photo-hint">
                PNG or JPEG, at most 200 KB. A plain background and a clear, front-facing face work best.
              </p>
              <input
                id="photo-file"
                type="file"
                accept="image/png,image/jpeg"
                className="file-input"
                aria-describedby={`photo-hint${fileError ? " photo-err" : ""}`}
                aria-invalid={fileError ? true : undefined}
                onChange={(e) => choose(e.target.files?.[0])}
              />
              {fileError ? (
                <p id="photo-err" className="field-error" role="alert">
                  <Icon name="alert" size={16} />
                  <span>{fileError}</span>
                </p>
              ) : null}
            </div>
            {file ? <KeyValue items={[{ label: "Selected file", value: file.name }, { label: "Size", value: `${Math.ceil(file.size / 1024)} KB`, mono: true }]} /> : null}
          </div>
        </div>

        {upload.isPending ? (
          <div>
            <div className="progress" role="progressbar" aria-label="Upload progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
              <span style={{ width: `${Math.round(progress * 100)}%` }} />
            </div>
            <p className="progress-label">Uploading {Math.round(progress * 100)}%</p>
          </div>
        ) : null}

        {err ? <ErrorState error={err} title={err.status === 400 || err.status === 413 ? "This photo was not accepted." : undefined} onRetry={file ? () => setConfirm(true) : undefined} /> : null}

        <div className="form-actions">
          <Button disabled={!file || upload.isPending} onClick={() => file && setConfirm(true)}>
            Replace photo
          </Button>
          {app.data ? (
            <span className="muted">
              Current photo: version <span className="mono">{app.data.photoVersion ?? "Not yet"}</span>
            </span>
          ) : null}
        </div>
      </Panel>

      <ConfirmDialog
        open={confirm}
        title="Replace your photo and your admit card?"
        confirmLabel="Replace photo"
        busy={upload.isPending}
        onConfirm={() => file && upload.mutate(file)}
        onCancel={() => !upload.isPending && setConfirm(false)}
      >
        <p>
          {current ? `Your admit card version ${current.version} stops being valid at once.` : "Any admit card issued to you stops being valid at once."} A new card is generated first in the queue.
        </p>
        <p>Do not print the old card. It will be refused at the gate.</p>
      </ConfirmDialog>
    </CandidatePage>
  );
}
