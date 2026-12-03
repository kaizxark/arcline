/** Animated ARCline indicator for the running Chat status. */
import css from './ChatView.module.css'

/**
 * Render the decorative running ARCline icon.
 * @returns animated ARCline arc SVG that stays static under reduced motion.
 */
export function RunningWhaleTail() {
  return (
    <span className={css.runningIcon} aria-hidden="true">
      <svg className={css.runningArcSvg} width="100%" height="100%" viewBox="0 0 24 24" fill="none">
        <circle
          className={css.runningArcRing}
          cx="12"
          cy="12"
          r="9"
          stroke="currentColor"
          strokeWidth="2.4"
          strokeDasharray="38 18"
          strokeLinecap="round"
        />
        <path
          d="M7.5 13.5L12 9L16.5 13.5"
          stroke="currentColor"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="12" cy="15.5" r="1.4" fill="currentColor" />
      </svg>
    </span>
  )
}
