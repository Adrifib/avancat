import { ArrowLeft, CornerDownRight, Hash, LockKeyhole, MessagesSquare, Reply, Send, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { ApiError, api, errorMessage, write } from "../../api";
import { formatDateTime, formatTime, plural } from "../../format";
import type { Channel, Me, Post, PostsPage } from "../../types";
import { Button, Empty, ErrorState, Field, Loading } from "../../ui";
import { useBack } from "../../ui/useBack";
import { useLoad } from "../../ui/useLoad";
import Avatar from "./Avatar";
import { CommunityBadges, UsernameForm } from "./CommunityIdentity";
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
  useBack(close);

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

  function backToList() {
    returningToList.current = true;
    setSelected(null);
  }
  useBack(backToList, Boolean(channel));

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
    <section className={`screen forum ${channel ? "forum-has-channel" : ""}`} aria-label="Fòrum de la comunitat">
      <header className="forum-top">
        <div className="forum-brand">
          <span className="forum-brand-icon" aria-hidden="true"><MessagesSquare size={22} /></span>
          <div>
            <h1>Comunitat</h1>
            <p className="note">Converses entre pacients i professionals verificats. Tot el que hi escrius és públic dins l’app.</p>
          </div>
        </div>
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
      {channels.loading && !channels.data && <Loading label="Carregant els canals…" />}
      {channels.data && (
        <div className="forum-layout">
          <nav className="forum-sidebar" aria-labelledby="forum-channels-title">
            <h2 id="forum-channels-title" ref={listTitle} tabIndex={-1}>Canals</h2>
            {channels.data.length === 0 && <Empty>Encara no hi ha canals.</Empty>}
            <ul className="forum-channels">
              {channels.data.map((item) => (
                <li key={item.id}>
                  <button type="button" className={`forum-channel ${item.id === selected ? "forum-channel-on" : ""}`}
                    aria-current={item.id === selected ? "true" : undefined}
                    aria-labelledby={`forum-channel-${item.id}`} onClick={() => setSelected(item.id)}>
                    <span className="forum-channel-hash" aria-hidden="true">
                      {item.professional_only ? <LockKeyhole size={16} /> : <Hash size={16} />}
                    </span>
                    <span className="forum-channel-text">
                      <strong id={`forum-channel-${item.id}`}>{item.name}</strong>
                      <span className="note">{item.description}</span>
                    </span>
                    <span className="forum-channel-count" aria-label={plural(item.post_count, "publicació", "publicacions")}>{item.post_count}</span>
                  </button>
                </li>
              ))}
            </ul>
            {account.data?.username && (
              <div className="forum-me">
                <Avatar username={account.data.username} avatar={account.data.avatar} size={32} />
                <span><strong>{account.data.username}</strong><span className="note">La teva identitat pública</span></span>
              </div>
            )}
          </nav>
          <div className="forum-main">
            {channel ? (
              <ChannelView key={channel.id} channel={channel} onCountChange={updateCount}
                onBack={backToList} />
            ) : (
              <div className="forum-placeholder">
                <MessagesSquare size={36} aria-hidden="true" />
                <p>Tria un canal per llegir i participar.</p>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

const GROUP_MS = 5 * 60 * 1000;

function snippet(text: string) {
  return text.length > 90 ? `${text.slice(0, 90)}…` : text;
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
  const canPost = channel.can_post !== false;
  const stream = useRef<HTMLOListElement>(null);
  const stickToBottom = useRef(true);
  const count = [...body].length;
  const busy = action !== null || loading;
  const postsById = new Map(data?.posts.map((post) => [post.id, post]));
  const nextBefore = data?.next_before;
  // L'API retorna primer les més noves; el xat les mostra de la més antiga a la més nova.
  const ordered = [...(data?.posts ?? [])].reverse();

  useEffect(() => { title.current?.focus(); }, []);
  useEffect(() => {
    const node = stream.current;
    if (node && stickToBottom.current) node.scrollTop = node.scrollHeight;
  }, [data?.posts.length]);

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
    if (!canPost || !body.trim() || count > 2000) return;
    void run("publish", async () => {
      const post = await write<Post>(path, { body, reply_to: reply?.id ?? null }, "POST");
      stickToBottom.current = true;
      setData((page) => ({ posts: [post, ...(page?.posts ?? [])], next_before: page?.next_before ?? null }));
      // Al mòbil la pàgina és la que fa scroll: es mostra la publicació nova sobre el redactor.
      window.setTimeout(() => stream.current?.lastElementChild?.scrollIntoView({ block: "nearest" }), 50);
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
    stickToBottom.current = false;
    void run("page", async () => {
      const page = await api<PostsPage>(`${path}?${new URLSearchParams({ before })}`);
      setData((current) => ({
        posts: [...(current?.posts ?? []), ...page.posts.filter((post) => !postsById.has(post.id))],
        next_before: page.next_before,
      }));
    });
  }

  return (
    <section className="forum-channel-view" aria-labelledby="forum-channel-title">
      <header className="forum-channel-head">
        <Button variant="ghost" className="forum-back" onClick={onBack}><ArrowLeft size={18} aria-hidden="true" />Torna als canals</Button>
        <div className="forum-channel-title">
          <h2 id="forum-channel-title" ref={title} tabIndex={-1}>
            <span aria-hidden="true">{channel.professional_only ? <LockKeyhole size={18} /> : <Hash size={18} />}</span>{channel.name}
          </h2>
          <p className="note">{channel.description}</p>
        </div>
      </header>
      <div role="status" aria-live="polite" className={notice ? "note forum-notice" : "sr-only"}>{notice}</div>
      {failure && <ErrorState message={failure} />}
      {error && <ErrorState message={error} onRetry={reload} />}
      {loading && !data && <Loading label="Carregant les publicacions…" />}
      {data && (
        <ol className="forum-stream" aria-label="Publicacions" ref={stream}
          onScroll={(event) => {
            const node = event.currentTarget;
            stickToBottom.current = node.scrollHeight - node.scrollTop - node.clientHeight < 40;
          }}>
          {nextBefore && (
            <li className="forum-more">
              <Button variant="secondary" disabled={busy} onClick={() => more(nextBefore)}>
                {action === "page" ? "Carregant…" : "Mostra publicacions anteriors"}
              </Button>
            </li>
          )}
          {data.posts.length === 0 && <li><Empty>Encara no hi ha publicacions en aquest canal. Sigues la primera persona a escriure-hi.</Empty></li>}
          {ordered.map((post, index) => {
            const previous = ordered[index - 1];
            const grouped = Boolean(previous && !post.reply_to && previous.author.username === post.author.username
              && new Date(post.created_at).getTime() - new Date(previous.created_at).getTime() < GROUP_MS);
            const parent = post.reply_to ? postsById.get(post.reply_to) : undefined;
            return (
              <li key={post.id} className={`forum-item ${grouped ? "forum-item-grouped" : ""}`}>
                {post.reply_to && (
                  <p className="forum-reply-ref">
                    <CornerDownRight size={14} aria-hidden="true" />
                    {parent ? <>En resposta a <strong>{parent.author.username}</strong>: <span>{snippet(parent.body)}</span></> : "En resposta a una altra publicació"}
                  </p>
                )}
                <article className={`forum-msg ${grouped ? "forum-msg-grouped" : ""} ${post.mine ? "forum-msg-mine" : ""}`}
                  aria-label={`Publicació de ${post.author.username}`}>
                  <div className="forum-msg-row">
                    <div className="forum-msg-avatar">
                      {grouped ? <time className="forum-msg-hover-time" dateTime={post.created_at}>{formatTime(post.created_at)}</time>
                        : <Avatar username={post.author.username} avatar={post.author.avatar} size={40} />}
                    </div>
                    <div className="forum-msg-content">
                      {!grouped && (
                        <header className="forum-msg-head">
                          <strong className="forum-msg-author">{post.author.username}</strong>
                          <CommunityBadges badge={post.author.badge} fictitious={post.author.fictitious} />
                          <time className="note" dateTime={post.created_at}>{formatDateTime(post.created_at)}</time>
                        </header>
                      )}
                      <p className="forum-post-body">{post.body}</p>
                      {pendingDelete === post.id && (
                        <div className="forum-confirm" role="group" aria-label="Confirmació de supressió">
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
                    </div>
                    <div className="forum-msg-actions">
                      {canPost && (
                        <button type="button" className="forum-icon-btn" disabled={busy} aria-label="Respon" title="Respon"
                          onClick={() => { setReply(post); composer.current?.focus(); }}><Reply size={16} aria-hidden="true" /></button>
                      )}
                      {post.mine && pendingDelete !== post.id && (
                        <button type="button" className="forum-icon-btn" disabled={busy} aria-label="Suprimeix" title="Suprimeix"
                          onClick={() => setPendingDelete(post.id)}><Trash2 size={16} aria-hidden="true" /></button>
                      )}
                    </div>
                  </div>
                </article>
              </li>
            );
          })}
        </ol>
      )}
      {!canPost && (
        <p className="forum-locked"><LockKeyhole size={18} aria-hidden="true" />
          {channel.professional_only ? "Només hi poden publicar professionals verificats." : "Pots llegir aquest canal, però no publicar-hi ni respondre."}
        </p>
      )}
      {canPost && (
        <form className="forum-composer" onSubmit={publish} aria-busy={action === "publish"}>
          {reply && (
            <div className="forum-replying">
              <span><CornerDownRight size={14} aria-hidden="true" /> Resposta a <strong>{reply.author.username}</strong></span>
              <Button variant="ghost" onClick={() => { setReply(null); composer.current?.focus(); }}>Cancel·la la resposta</Button>
            </div>
          )}
          <Field label={reply ? "Escriu una resposta" : "Escriu una publicació"} htmlFor="forum-body"
            hint={`En publicar, es veurà que escrius a #${channel.name}, i el canal pot revelar informació sobre la teva salut. Evita incloure dades d’identificació. Màxim 2.000 caràcters.`}>
            <div className="forum-composer-row">
              <textarea id="forum-body" ref={composer} rows={2} value={body} readOnly={action === "publish"}
                placeholder={`Escriu a #${channel.name}`}
                aria-describedby="forum-body-hint forum-character-count" aria-invalid={count > 2000 || undefined}
                onChange={(event) => setBody(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) event.currentTarget.form?.requestSubmit();
                }} />
              <Button type="submit" disabled={busy || !data || !body.trim() || count > 2000}>
                <Send size={18} aria-hidden="true" />{action === "publish" ? "Publicant…" : reply ? "Envia la resposta" : "Publica"}
              </Button>
            </div>
          </Field>
          <p id="forum-character-count" className={`note ${count > 2000 ? "forum-over" : ""}`}>{count} / 2.000</p>
        </form>
      )}
    </section>
  );
}
