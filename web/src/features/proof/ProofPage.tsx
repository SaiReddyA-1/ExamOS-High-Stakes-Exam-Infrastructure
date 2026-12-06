import { useEffect, useRef } from "react";
import { PageHeading } from "../../design";
import { LiveInvariants } from "./Live";
import { NumbersVsTargets } from "./Numbers";
import { RequirementsBoard } from "./Requirements";
import { TestHistory } from "./History";
import { Analytics } from "./Analytics";
import "./proof.css";

const SECTIONS = [
  { id: "board", n: "1", title: "Requirements board" },
  { id: "live", n: "2", title: "Live invariants" },
  { id: "numbers", n: "3", title: "Numbers against targets" },
  { id: "history", n: "4", title: "Test history" },
  { id: "analytics", n: "5", title: "Analytics" },
] as const;

export function ProofPage() {
  const root = useRef<HTMLDivElement>(null);
  /* the sticky chip row sits under the sticky top bar, whatever height that bar has at this width */
  useEffect(() => {
    const bar = document.querySelector<HTMLElement>(".topbar");
    const el = root.current;
    if (!bar || !el) return;
    const set = () => el.style.setProperty("--topbar-h", `${bar.getBoundingClientRect().height}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(bar);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={root} className="page proof">
      <PageHeading
        eyebrow="Live proof"
        title="What was tested, and what held"
        documentTitle="Proof"
        lead="Every claim on this page comes from a recorded run or a live check, and a failure is shown as a failure. Nothing here is personal data."
      />
      <nav aria-label="On this page" className="proof-toc">
        <ol>
          {SECTIONS.map((s) => (
            <li key={s.id}>
              <a href={`#${s.id}`}>{s.title}</a>
            </li>
          ))}
        </ol>
      </nav>

      <section id="board" aria-labelledby="h-board" className="proof-section">
        <h2 id="h-board" className="proof-h2">1. Requirements board</h2>
        <RequirementsBoard />
      </section>
      <section id="live" aria-labelledby="h-live" className="proof-section">
        <h2 id="h-live" className="proof-h2">2. Live invariants</h2>
        <LiveInvariants />
      </section>
      <section id="numbers" aria-labelledby="h-numbers" className="proof-section">
        <h2 id="h-numbers" className="proof-h2">3. Numbers against targets</h2>
        <NumbersVsTargets />
      </section>
      <section id="history" aria-labelledby="h-history" className="proof-section">
        <h2 id="h-history" className="proof-h2">4. Test history</h2>
        <TestHistory />
      </section>
      <section id="analytics" aria-labelledby="h-analytics" className="proof-section">
        <h2 id="h-analytics" className="proof-h2">5. Analytics</h2>
        <Analytics />
      </section>
    </div>
  );
}
