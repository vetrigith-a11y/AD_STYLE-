import { Check, EyeOff, MessageSquareQuote, Reply, Star, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { ConfirmDialog, Modal } from "../components/ui/overlays.jsx";
import { Button, cx, EmptyState, ErrorState, Field, GlassCard, PageHeader, Pagination, SearchInput, Segmented, Select, Skeleton, StatusBadge, Textarea, Thumb } from "../components/ui/primitives.jsx";
import { api } from "../lib/api.js";
import { useAuth } from "../lib/auth.jsx";
import { date } from "../lib/format.js";
import { useApi, useSearchFilter, useUrlFilters } from "../lib/hooks.js";
import { useToast } from "../lib/toast.jsx";

const DEFAULTS = { status: "", rating: "", search: "", page: 1 };

function Stars({ rating }) {
  return (
    <span className="inline-flex gap-0.5" aria-label={`${rating} out of 5 stars`}>
      {[1, 2, 3, 4, 5].map((n) => <Star key={n} className={cx("size-3.5", n <= rating ? "fill-[#ffb15c] text-[#ffb15c]" : "text-white/20")} />)}
    </span>
  );
}

export default function Reviews() {
  const { can } = useAuth();
  const toast = useToast();
  const [filters, setFilters] = useUrlFilters(DEFAULTS);
  const [searchText, setSearchText] = useSearchFilter(filters, setFilters);
  const { data, error, reload, setData } = useApi("/reviews", { ...filters, limit: 10 });
  const [replying, setReplying] = useState(null);
  const [reply, setReply] = useState("");
  const [toDelete, setToDelete] = useState(null);
  const canWrite = can("reviews:write");
  const sqlUnavailable = error?.status === 503;
  const counts = data?.counts || {};

  const update = async (review, patch, message) => {
    try {
      const result = await api.patch(`/reviews/${review._id}`, patch);
      setData((current) => ({ ...current, items: current.items.map((item) => (item._id === review._id ? { ...item, ...result.review, product: item.product } : item)) }));
      toast.success(message);
      return true;
    } catch (err) {
      toast.error(err);
      return false;
    }
  };

  const remove = async () => {
    try {
      await api.del(`/reviews/${toDelete._id}`);
      toast.success("Review deleted.");
      reload();
    } catch (err) {
      toast.error(err);
      throw err;
    }
  };

  return (
    <div>
      <PageHeader
        title="Reviews"
        subtitle={data?.averageRating ? `Average approved rating ${data.averageRating.toFixed(1)} / 5` : "Customer reviews submitted on the storefront, moderated before they appear."}
      />
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <Segmented size="sm" layoutId="review-status" value={filters.status} onChange={(status) => setFilters({ status })}
          options={[{ value: "", label: "All" }, { value: "pending", label: "Pending", count: counts.pending || 0 }, { value: "approved", label: "Approved", count: counts.approved || 0 }, { value: "hidden", label: "Hidden", count: counts.hidden || 0 }]}
        />
        <Select value={filters.rating} onChange={(event) => setFilters({ rating: event.target.value })} className="w-40" aria-label="Rating">
          <option value="">Any rating</option>
          {[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{n} star{n > 1 ? "s" : ""}</option>)}
        </Select>
        <SearchInput value={searchText} onChange={setSearchText} placeholder="Search reviews…" className="w-full sm:w-64" />
      </div>

      {sqlUnavailable ? (
        <GlassCard><EmptyState icon={MessageSquareQuote} title="Reviews SQL setup pending" description="The SQL review repository is not enabled yet. Once ProductReviews permissions are granted on AD_STYLE_WEBSITE, customer reviews can be moderated here." action={<Button size="sm" onClick={reload}>Check again</Button>} /></GlassCard>
      ) : error ? <GlassCard><ErrorState error={error} onRetry={reload} /></GlassCard> : !data ? (
        <div className="space-y-4">{[1, 2, 3].map((i) => <Skeleton key={i} className="h-36 rounded-3xl" />)}</div>
      ) : data.items.length === 0 ? (
        <GlassCard>
          <EmptyState icon={MessageSquareQuote} title={filters.status || filters.rating || filters.search ? "No reviews match" : "No reviews yet"} description="Reviews arrive from the storefront through POST /api/public/products/:id/reviews and wait here for approval." />
        </GlassCard>
      ) : (
        <div className="space-y-4">
          {data.items.map((review, index) => (
            <GlassCard key={review._id} delay={Math.min(index * 0.04, 0.3)} className="p-5">
              <div className="flex flex-col gap-4 sm:flex-row">
                {review.product && (
                  <Link to={`/products/${review.product._id}`} className="flex shrink-0 items-center gap-3 sm:w-52 sm:flex-col sm:items-start">
                    <Thumb src={review.product.image} className="size-14 rounded-xl" />
                    <span className="line-clamp-2 text-xs text-ink-2 hover:text-accent-2">{review.product.name}</span>
                  </Link>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Stars rating={review.rating} />
                    <StatusBadge status={review.status} />
                    <span className="text-xs text-ink-3">{review.customerName} · {date(review.createdAt)}</span>
                  </div>
                  {review.title && <p className="mt-2 font-semibold text-ink">{review.title}</p>}
                  <p className="mt-1 text-sm leading-relaxed whitespace-pre-wrap text-ink-2">{review.body}</p>
                  {review.reply && <p className="mt-3 rounded-xl bg-accent/[0.08] p-3 text-sm text-ink-2 ring-1 ring-accent/20"><span className="font-semibold text-accent-2">AD STYLE replied:</span> {review.reply}</p>}
                  {canWrite && (
                    <div className="mt-4 flex flex-wrap gap-2">
                      {review.status !== "approved" && <Button size="sm" variant="primary" icon={Check} onClick={() => update(review, { status: "approved" }, "Review approved and visible on the store.")}>Approve</Button>}
                      {review.status !== "hidden" && <Button size="sm" icon={EyeOff} onClick={() => update(review, { status: "hidden" }, "Review hidden.")}>Hide</Button>}
                      <Button size="sm" variant="ghost" icon={Reply} onClick={() => { setReplying(review); setReply(review.reply || ""); }}>{review.reply ? "Edit reply" : "Reply"}</Button>
                      <Button size="sm" variant="ghost" icon={Trash2} onClick={() => setToDelete(review)} className="hover:text-[#ff8b8b]">Delete</Button>
                    </div>
                  )}
                </div>
              </div>
            </GlassCard>
          ))}
          <Pagination {...data} onChange={(page) => setFilters({ page })} />
        </div>
      )}

      <Modal open={Boolean(replying)} onClose={() => setReplying(null)} size="sm" title="Reply to review" subtitle={replying ? `${replying.customerName} · ${replying.rating}/5` : ""}
        footer={<><Button variant="ghost" onClick={() => setReplying(null)}>Cancel</Button><Button variant="primary" onClick={async () => { if (await update(replying, { reply: reply.trim() }, reply.trim() ? "Reply saved." : "Reply removed.")) setReplying(null); }}>Save reply</Button></>}
      >
        <Field label="Public reply" hint="Shown under the review once it is approved."><Textarea rows={4} value={reply} onChange={(event) => setReply(event.target.value)} maxLength={1000} autoFocus /></Field>
      </Modal>
      <ConfirmDialog open={Boolean(toDelete)} onClose={() => setToDelete(null)} onConfirm={remove} title="Delete review?" message="The review will be permanently deleted. To keep it but remove it from the store, hide it instead." />
    </div>
  );
}
