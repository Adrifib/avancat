import { ArrowLeft, ChevronRight, LockKeyhole, MessagesSquare } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ApiError, api, errorMessage, write } from "../../api";
import { formatDateTime, plural } from "../../format";
import type { Channel, Me, Post, PostsPage } from "../../types";
import { Button, Empty, ErrorState, Field, Loading } from "../../ui";
import { useLoad } from "../../ui/useLoad";
import { CommunityAuthor, UsernameForm } from "./CommunityIdentity";
import "./forum.css";

export function ForumEntry() {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        <MessagesSquare size={20} aria-hidden="true" />Comunitat
      </Button>
      {open && <ForumSheet onClose={() => setOpen(false)} />}
    </>
  );
}

function ForumSheet({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);

  function close() {
    dialog.current?.close();
    onClose();
  }

  return (
    <dialog className="forum-dialog" ref={dialog} aria-label="Comunitat" onCancel={(event) => {
      event.preventDefault();
      close();
    }}>
      <ForumScreen onBack={close} />
    </dialog>
  );
}

export function ForumScreen({ onBack }: { onBack?: () => void }) {
  const channels = useLoad(() => api<Channel[]>("/forum/channels"));
  const account = useLoad(() => api<Me>("/community/me"));
  const [selected, setSelected] = useState<Channel["id"] | null>(null);
  const [notice, setNotice] = useState("");
  const listTitle = useRef<HTMLHeadingElement>(null);
  const returningToList = useRef(false);
  const channel = channels.data?.find(({ id }) => id === selected);
  const needsUsername = account.data?.username === null;

  useEffect(() => {
    if (!selected && returningToList.current) {
      listTitle.current?.focus();
      returningToList.current = false;
    }
  }, [selected]);

  function saveUsername(next: Me) {
    account.setData(next);
    void channels.reload();
    setNotice("Nom d’usuari desat.");
  }

  function updateCount(count: number) {
    channels.setData((items) => items?.map((item) =>
      item.id === selected ? { ...item, post_count: Math.max(0, item.post_count + count) } : item,
    ) ?? null);
  }

  return (
    <section className="screen forum" aria-label="Fòrum de la comunitat">
      <header className="screen-head">
        <h1>Comunitat</h1>
        {onBack && <Button variant="ghost" onClick={onBack}><ArrowLeft size={18} aria-hidden="true" />Tornar</Button>}
      </header>
      <div role="status" className={notice ? "note" : "sr-only"}>{notice}</div>
      {account.error && <ErrorState message={account.error} onRetry={account.reload} />}
      {channels.error && <ErrorState message={channels.error} onRetry={channels.reload} />}
      {needsUsername && (
        <section className="card stack" aria-label="Tria un nom d’usuari">
          <p>Tria un nom d’usuari públic per participar al fòrum.</p>
          <UsernameForm username={null} onSaved={saveUsername} />
        </section>
      )}
      {channel ? (
        <ChannelView key={channel.id} channel={channel} onCountChange={updateCount}
          onBack={() => { returningToList.current = true; setSelected(null); }} />
      ) : channels.data ? (
        <section className="stack" aria-labelledby="forum-channels-title">
          <h2 id="forum-channels-title" ref={listTitle} tabIndex={-1}>Canals</h2>
          {channels.data.length === 0 && <Empty>Encara no hi ha canals.</Empty>}
          <ul className="forum-list">
            {channels.data.map((item) => (
              <li key={item.id}>
                <Button variant="secondary" className="forum-channel"
                  aria-labelledby={`forum-channel-${item.id}`} onClick={() => setSelected(item.id)}>
                  <span>
                    <strong id={`forum-channel-${item.id}`}>{item.name}</strong>
                    <span className="note">{item.description}</span>
                    <span className="note">{plural(item.post_count, "publicació", "publicacions")}</span>
                  </span>
                  <ChevronRight size={20} aria-hidden="true" />
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : channels.loading ? <Loading label="Carregant els canals…" /> : null}
    </section>
  );
}

function ChannelView({ channel, onBack, onCountChange }: {
  channel: Channel;
  onBack: () => void;
  onCountChange: (count: number) => void;
}) {
  const path = `/forum/channels/${channel.id}/posts`;
  const { data, error, loading, reload, setData } = useLoad(() => api<PostsPage>(path), [path]);
  const [body, setBody] = useState("");
  const [reply, setReply] = useState<Post | null>(null);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [action, setAction] = useState<"publish" | "delete" | "page" | null>(null);
  const [failure, setFailure] = useState("");
  const [notice, setNotice] = useState("");
  const title = useRef<HTMLHeadingElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const count = [...body].length;
  const busy = action !== null || loading;
  const postsById = new Map(data?.posts.map((post) => [post.id, post]));
  const nextBefore = data?.next_before;

  useEffect(() => { title.current?.focus(); }, []);

  async function run(nextAction: NonNullable<typeof action>, task: () => Promise<void>) {
    if (busy) return;
    setAction(nextAction);
    setFailure("");
    setNotice("");
    try {
      await task();
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setAction(null);
    }
  }

  function publish(event: FormEvent) {
    event.preventDefault();
    if (!channel.can_post || !body.trim() || count > 2000) return;
    void run("publish", async () => {
      const post = await write<Post>(path, { body, reply_to: reply?.id ?? null }, "POST");
      setData((page) => ({ posts: [post, ...(page?.posts ?? [])], next_before: page?.next_before ?? null }));
      setBody("");
      setReply(null);
      onCountChange(1);
      setNotice("Publicació enviada.");
    });
  }

  function remove(id: string) {
    void run("delete", async () => {
      try {
        await api<void>(`/forum/posts/${encodeURIComponent(id)}`, { method: "DELETE" });
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 404) throw error;
      }
      setData((page) => page && { ...page, posts: page.posts.filter((post) => post.id !== id) });
      if (reply?.id === id) setReply(null);
      setPendingDelete(null);
      onCountChange(-1);
      title.current?.focus();
      setNotice("Publicació suprimida.");
    });
  }

  function more(before: string) {
    void run("page", async () => {
      const page = await api<PostsPage>(`${path}?${new URLSearchParams({ before })}`);
      setData((current) => ({
        posts: [...(current?.posts ?? []), ...page.posts.filter((post) => !postsById.has(post.id))],
        next_before: page.next_before,
      }));
    });
  }

  return (
    <section className="stack" aria-labelledby="forum-channel-title">
      <div className="row"><Button variant="ghost" onClick={onBack}><ArrowLeft size={18} aria-hidden="true" />Torna als canals</Button></div>
      <div>
        <h2 id="forum-channel-title" ref={title} tabIndex={-1}>{channel.name}</h2>
        <p className="note">{channel.description}</p>
      </div>
      {channel.professional_only && !channel.can_post && (
        <p className="safety"><LockKeyhole size={18} aria-hidden="true" />Només hi poden publicar professionals verificats.</p>
      )}
      {channel.can_post && (
        <form className="card stack" onSubmit={publish} aria-busy={action === "publish"}>
          {reply && (
            <div className="row">
              <span>Resposta a <strong>{reply.author.username}</strong></span>
              <Button variant="ghost" onClick={() => { setReply(null); composer.current?.focus(); }}>Cancel·la la resposta</Button>
            </div>
          )}
          <Field label={reply ? "Escriu una resposta" : "Escriu una publicació"} htmlFor="forum-body"
            hint="Evita incloure dades de salut o d’identificació. Màxim 2.000 caràcters.">
            <textarea id="forum-body" ref={composer} rows={4} value={body} readOnly={action === "publish"}
              aria-describedby="forum-body-hint forum-character-count" aria-invalid={count > 2000 || undefined}
              onChange={(event) => setBody(event.target.value)} />
          </Field>
          <p id="forum-character-count" className="note">{count} / 2.000</p>
          <Button type="submit" disabled={busy || !data || !body.trim() || count > 2000}>
            {action === "publish" ? "Publicant…" : reply ? "Envia la resposta" : "Publica"}
          </Button>
        </form>
      )}
      <div role="status" aria-live="polite" className={notice ? "note" : "sr-only"}>{notice}</div>
      {failure && <ErrorState message={failure} />}
      {error && <ErrorState message={error} onRetry={reload} />}
      {loading && !data && <Loading label="Carregant les publicacions…" />}
      {data && (
        <>
          {data.posts.length === 0 && <Empty>Encara no hi ha publicacions en aquest canal.</Empty>}
          <ul className="forum-list" aria-label="Publicacions">
            {data.posts.map((post) => {
              const parent = post.reply_to ? postsById.get(post.reply_to) : undefined;
              return (
                <li key={post.id}>
                  <article className="card stack" aria-label={`Publicació de ${post.author.username}`}>
                    <header className="stack">
                      <CommunityAuthor author={post.author} />
                      <time className="note" dateTime={post.created_at}>{formatDateTime(post.created_at)}</time>
                    </header>
                    {post.reply_to && <p className="note">{parent ? `En resposta a ${parent.author.username}` : "En resposta a una altra publicació"}</p>}
                    <p className="forum-post-body">{post.body}</p>
                    <div className="row">
                      {channel.can_post && (
                        <Button variant="ghost" disabled={busy} onClick={() => { setReply(post); composer.current?.focus(); }}>Respon</Button>
                      )}
                      {post.mine && pendingDelete !== post.id && (
                        <Button variant="ghost" disabled={busy} onClick={() => setPendingDelete(post.id)}>Suprimeix</Button>
                      )}
                    </div>
                    {pendingDelete === post.id && (
                      <div className="stack" role="group" aria-label="Confirmació de supressió">
                        <p>Vols suprimir aquesta publicació?</p>
                        <div className="row">
                          <Button variant="secondary" autoFocus disabled={busy} onClick={() => {
                            setPendingDelete(null);
                            title.current?.focus();
                          }}>Cancel·la</Button>
                          <Button variant="danger" disabled={busy} onClick={() => remove(post.id)}>Suprimeix la publicació</Button>
                        </div>
                      </div>
                    )}
                  </article>
                </li>
              );
            })}
          </ul>
          {nextBefore && (
            <Button variant="secondary" disabled={busy} onClick={() => more(nextBefore)}>
              {action === "page" ? "Carregant…" : "Mostra publicacions anteriors"}
            </Button>
          )}
        </>
      )}
    </section>
  );
}
