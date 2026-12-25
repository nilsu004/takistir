import { useEffect, useRef, useState } from 'react';
import {
  attachmentTypes,
  downloadUrl,
  isClosedChat,
  listAttachments,
  prepareAttachment,
} from './support-attachments.js';
import './attachments.css';

const senders = { agent: 'Support', customer: 'Customer', guest: 'Guest' };

function size(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return Math.ceil(bytes / 1024) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

export function AttachmentList({ id, files, agent }) {
  const list = useRef(null);
  useEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [files.length]);
  if (!files.length) return null;
  return (
    <details className="chat-files" open>
      <summary>Shared files ({files.length})</summary>
      <ul ref={list}>
        {files.map(
          ({ id: fileId, filename, senderKind, mimeType, byteSize }) => {
            const url = downloadUrl(id, fileId);
            const mine = agent === (senderKind === 'agent');
            return (
              <li key={fileId}>
                <a
                  href={url}
                  download={filename}
                  aria-label={'Download ' + filename}
                >
                  {mimeType.startsWith('image/') ? (
                    <img loading="lazy" src={url} alt="" />
                  ) : (
                    <span className="file-type">
                      {mimeType.split('/')[1].toUpperCase()}
                    </span>
                  )}
                  <span>
                    <b>{filename}</b>
                    <small>
                      {mine ? 'You' : senders[senderKind]} · {size(byteSize)}
                    </small>
                  </span>
                  <svg
                    width="18"
                    height="18"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    aria-hidden="true"
                  >
                    <path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5" />
                  </svg>
                </a>
                {mimeType.startsWith('video/') && (
                  <video
                    controls
                    playsInline
                    preload="none"
                    src={url}
                    aria-label={filename}
                  />
                )}
              </li>
            );
          },
        )}
      </ul>
    </details>
  );
}

export function ChatAttachments({
  id,
  active = true,
  agent = false,
  messages,
  startChat,
  onMessage,
  onUnavailable,
  disabled,
  closed,
  uploading,
  setUploading,
}) {
  const input = useRef(null);
  const request = useRef(null);
  const [transfer, setTransfer] = useState(null);
  const [error, setError] = useState('');
  const [listError, setListError] = useState('');
  const [files, setFiles] = useState([]);
  const [revision, refresh] = useState(0);

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (!id || !active) return;
    const controller = new AbortController();
    const { signal } = controller;
    listAttachments(id, signal).then(
      (items) => {
        if (signal.aborted) return;
        setFiles(items);
        setListError('');
      },
      (e) => {
        if (signal.aborted) return;
        if ([401, 403, 404].includes(e.status)) setFiles([]);
        setListError(e.message);
      },
    );
    return () => controller.abort();
  }, [id, active, messages, revision]);

  function choose(event) {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    setError('');
    try {
      setTransfer(prepareAttachment(file));
    } catch (e) {
      setError(e.message);
    }
  }

  async function send() {
    if (request.current || disabled || closed) return;
    const controller = new AbortController();
    request.current = controller;
    setUploading(true);
    setError('');
    try {
      const conversation = id || (await startChat());
      const message = await transfer.send(
        conversation,
        (saved) => {
          if (controller.signal.aborted) return;
          setFiles((old) =>
            old.some((f) => f.id === saved.id) ? old : [...old, saved],
          );
          refresh((n) => n + 1);
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      onMessage(message);
      setTransfer(null);
    } catch (e) {
      if (controller.signal.aborted) return;
      if (isClosedChat(e) || e.status === 404) {
        setTransfer(null);
        onUnavailable(e);
      }
      setError(e.message);
    } finally {
      request.current = null;
      setUploading(false);
    }
  }

  return (
    <div className="chat-attachments">
      <AttachmentList id={id} files={files} agent={agent} />
      {listError && (
        <div role="alert">
          {listError}{' '}
          <button type="button" onClick={() => refresh((n) => n + 1)}>
            Reload files
          </button>
        </div>
      )}
      {error && (
        <div role="alert">
          {transfer?.uploaded && 'File uploaded. '}
          {error}
        </div>
      )}
      {!closed && (
        <div className="file-controls">
          <input
            hidden
            type="file"
            ref={input}
            accept={attachmentTypes}
            onChange={choose}
          />
          {transfer ? (
            <>
              <span className="file-selected" title={transfer.name}>
                {transfer.name}
              </span>
              <button
                type="button"
                disabled={disabled || uploading}
                onClick={send}
              >
                {uploading
                  ? 'Sending…'
                  : transfer.uploaded
                    ? 'Retry notification'
                    : error
                      ? 'Retry upload'
                      : 'Send file'}
              </button>
              <button
                type="button"
                aria-label="Dismiss file"
                disabled={uploading}
                onClick={() => {
                  setTransfer(null);
                  setError('');
                }}
              >
                ×
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={disabled || uploading}
                onClick={() => input.current.click()}
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  aria-hidden="true"
                >
                  <path d="m20 11-9 9a5.7 5.7 0 0 1-8-8l10-10a4 4 0 0 1 5.7 5.7l-10 10a2 2 0 0 1-2.8-2.8l9-9" />
                </svg>
                Attach file
              </button>
              <small>PDF, image or video · 10 MB</small>
            </>
          )}
        </div>
      )}
    </div>
  );
}
