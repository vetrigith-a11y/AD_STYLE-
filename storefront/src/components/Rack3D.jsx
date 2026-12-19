/* The rack: a real 3D garment (GLB) on a 3D hanger, with drag-to-turn and zoom (scripts/three/rack3D.js). */
export default function Rack3D() {
  return (
    <>
    <section className="rk" id="sec-rack" aria-label="The rack: garments in 3D">
      <div className="rk-stage">
        <canvas className="rk-cv" tabIndex="0" aria-label="3D view of the garment on its hanger. Select it to open the details, then drag to turn it."></canvas>
        <p className="rk-eye"><span>The rack</span><i></i><span>In 3D</span></p>
        <div className="rk-prog" aria-hidden="true"><span className="rk-pa">01</span><i><b></b></i><span className="rk-pb">01</span></div>
        <div className="rk-info" aria-live="polite"></div>
        <p className="rk-load">Loading the 3D garment…</p>
        <div className="rk-foot">
          <p><b>AD STYLES</b><span>·</span><span>The rack</span><span>·</span><span>Scroll</span><span>·</span><span>Select</span><span>·</span><span>Turn</span></p>
          <div className="rk-arw"><button type="button" data-d="-1" aria-label="Previous piece">←</button><span>01 / 01</span><button type="button" data-d="1" aria-label="Next piece">→</button></div>
        </div>
        <div className="rk-det" role="dialog" aria-label="Garment details"></div>
        <button className="rk-close" type="button">Back to the rack ×</button>
        <div className="rk-dnav">
          <button type="button" data-d="-1" aria-label="Previous piece">←</button><button type="button" data-d="1" aria-label="Next piece">→</button>
          <div className="rk-fb" role="group" aria-label="Turn the garment"><button type="button" data-v="front" aria-pressed="true">Front</button><button type="button" data-v="back" aria-pressed="false">Back</button></div>
          <div className="rk-zoom"><button type="button" data-z="in" aria-label="Zoom in">+</button><button type="button" data-z="out" aria-label="Zoom out">−</button></div>
          <span className="rk-hint">Drag to turn · scroll or pinch to zoom</span>
        </div>
      </div>
      <div className="rk-run" aria-hidden="true"></div>
    </section>
    </>
  )
}
