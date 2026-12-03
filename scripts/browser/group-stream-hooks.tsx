import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { useNative } from "../../src/use-native";
import { nativeEvents } from "../../src/native-events";
const audit: any = { arrived: [], consumed: [] };
(window as any).audit = audit;
const identity = (generation: string) => ({
  connectionId: "stream-qa",
  principalId: "qa-user",
  scopeId: "qa-workspace",
  generation,
});
function Reader({
  generation,
  active,
}: {
  generation: string;
  active: boolean;
}) {
  const context = identity(generation),
    ctx: any = {
      workspace: { id: context.scopeId },
      management: { client: { context } },
      dataVersion: 0,
    };
  const read = useNative<any[]>(
    "/rows",
    ctx,
    [],
    0,
    async (signal) =>
      (await fetch("/rows?generation=" + generation, { signal })).json(),
    undefined,
    active ? 500 : 0,
    true,
  );
  useEffect(() => {
    audit.data = read.data;
    audit.generation = generation;
    audit.error = read.error;
  }, [read.data, generation, read.error]);
  return (
    <p id="status">
      {active ? "Running" : "Finished"} · visible rows: {read.data.length} ·{" "}
      {read.data[0]?.content}
    </p>
  );
}
function App() {
  const [active, setActive] = useState(true),
    [show, setShow] = useState(true),
    [generation, setGeneration] = useState("old"),
    [seen, setSeen] = useState<number[]>([]);
  useEffect(() => {
    audit.consumed = seen;
  }, [seen]);
  useEffect(
    () =>
      nativeEvents.subscribe(identity(generation), (e) =>
        setSeen((old) => [...old, Number(e.payload?.seq)]),
      ),
    [generation],
  );
  useEffect(() => {
    const stream = new EventSource("/events");
    stream.onmessage = (e) => {
      const frame = JSON.parse(e.data);
      audit.arrived.push(frame.event.payload.seq);
      nativeEvents.publish(frame.context, frame.event);
    };
    return () => stream.close();
  }, []);
  return (
    <main>
      <h1>Streaming hook regression</h1>
      {show && <Reader generation={generation} active={active} />}
      <p id="seen">{seen.join(",")}</p>
      <button onClick={() => setActive(false)}>Finish task</button>
      <button onClick={() => fetch("/burst")}>Emit event burst</button>
      <button onClick={() => setGeneration("new")}>Switch identity</button>
      <button onClick={() => setShow(false)}>Close reader</button>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
