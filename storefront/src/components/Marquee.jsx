/* Scrolling word strip under the hero (filled by scripts/marquee.js). */
export default function Marquee() {
  return (
    <>
    <div className="marq" aria-hidden="true"><div className="track" id="track"></div></div>
    </>
  )
}
