/** The mark is the product: one ring, one start dot on its edge. */
export default function BrandMark() {
  return <span className="brand-mark" aria-hidden="true"><svg viewBox="0 0 32 32" focusable="false"><circle className="mark-ring" cx="16" cy="16" r="12" /><circle className="mark-dot" cx="24.5" cy="7.5" r="4.5" /></svg></span>;
}
