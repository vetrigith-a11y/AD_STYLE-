/* Small status message (toast) shown after actions such as "Added to bag". */
export default function Toast() {
  return (
    <>
    <div className="toast" id="toast" role="status" aria-live="polite"></div>
    </>
  )
}
