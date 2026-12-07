import { animate } from "/vendor/anime.esm.min.js";
import { loadCampaign } from "./shift.js";

const byId = id => document.getElementById(id);
const action = byId("action");
const relaySwitch = byId("relay-switch");
const burstSwitch = byId("burst-switch");
const clips = byId("clips");
const map = byId("map");
const viewers = Array.from(map.querySelectorAll(".viewer"));
const relays = Object.fromEntries(Array.from(map.querySelectorAll("[data-port]"), node => [node.dataset.port, node]));
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const people = ["Jo", "Amir", "Luz", "Kit"];
const colors = Object.fromEntries(["mint", "warning", "muted", "map-line", "plot-line"].map(name => [
  name, getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim(),
]));
const order = ["warm", "outage", "expiry"];
const requested = new URLSearchParams(location.search).get("mission");
let requestedMission = order.includes(requested) ? requested : null;
const missions = {
  warm: {
    title: "Warm the Relays", speaker: "Nia", role: "Festival producer", objective: "Choose three clips to get closer to the crowd before opening night.",
    opening: "The gates are about to open",
    briefing: "You’re on festival dispatch. We can stage three clips before the crowd arrives. Choose what to load, then open the gates and watch the archive.",
    hint: "The festival replay is the most popular clip, followed by the stage camera. Prewarming spends origin requests now to move work out of the audience rush.",
    start: "Open the festival", legend: "Stage up to three clips", note: "Your run is compared with the same audience arriving at cold relays.",
  },
  outage: {
    title: "Relay Offline", speaker: "Vale", role: "Relay engineer", objective: "Stage backup copies, then take Relay B offline and keep the replay moving.",
    opening: "A storm over the harbor",
    briefing: "The storm is crossing the harbor. Relay B could drop. Stage three clips on backup relays, then make the call when its signal flickers.",
    hint: "Choose popular clips assigned to Relay B. Each backup is the next relay in that clip’s ranking. A copy staged there can answer immediately after the outage.",
    start: "Start the replay", legend: "Stage up to three backup clips", note: "Reserve copies go to the next relay for each clip.",
  },
  expiry: {
    title: "Replay Stampede", speaker: "Ivo", role: "Archive operator", objective: "Let a cached replay expire, send a burst, then diagnose the archive traffic.",
    opening: "The replay clock",
    briefing: "The replay is cached, but its expiry clock is ticking. When that copy expires, send a crowd to the same clip and watch how many requests reach me.",
    hint: "A cache lookup releases its lock before fetching from the origin. Several requests can all see a miss before the first refreshed copy arrives.",
    start: "Watch the expiry clock", legend: "", note: "",
  },
};
let state;
let selection = new Set();
let commandPending = false;
let actionVersion = 0;
let diagnosedRun = null;
const progress = loadCampaign();

function setText(id, text) {
  const element = byId(id);
  if (element && element.textContent !== String(text)) element.textContent = text;
}
function showError(message = "") {
  setText("error", message);
  byId("error").hidden = !message;
}
function isIdle() { return ["briefing", "complete", "error"].includes(state?.phase); }
function available(mission) { return order.indexOf(mission) === 0 || Boolean(progress[order[order.indexOf(mission) - 1]]); }
function completed() { return state.phase === "complete" && state.errors === 0 && (state.mission !== "expiry" || diagnosedRun === state.run); }
function saveProgress() {
  if (!completed()) return;
  progress[state.mission] = {
    title: missions[state.mission].title, delivered: state.served, origin: state.result?.origin ?? state.samples.reduce((sum, item) => sum + item.origin, 0),
    preparation: state.prep_requests ?? 0, baseline: state.result?.baseline_origin ?? null,
  };
  try { localStorage.setItem("relay-city-progress-v1", JSON.stringify(progress)); } catch { /* The campaign remains playable when browser storage is unavailable. */ }
}
function scene() {
  const mission = missions[state.mission];
  if (state.phase === "briefing") return [mission.opening, mission.briefing, "Awaiting dispatch", mission.start, "start"];
  if (state.phase === "error") return ["The shift was interrupted", "Read the message below, then try a fresh run.", "Mission interrupted", "Retry mission", "retry"];
  if (state.phase === "complete") {
    if (state.errors) return ["A break in the replay", "Some deliveries failed. Try the mission again and watch where the traffic stops.", "Run recorded", "Retry mission", "retry"];
    if (state.mission === "warm") return ["The gates are open", "The crowd is watching. Compare the audience traffic with the cold run, then count what your preparation cost.", "Run recorded", "Continue to Relay Offline", "next"];
    if (state.mission === "outage") return ["The city found another route", "The backups carried the replay. There’s another rush coming: this time the relay stays online, but its replay copy expires.", "Run recorded", "Continue to Replay Stampede", "next"];
    if (diagnosedRun !== state.run) return ["One clip. Several misses.", "The burst reached the archive. Look at the request count, then explain why the same replay was fetched more than once.", "Investigate the burst", "Check your diagnosis", "diagnose"];
    return ["The storm reaches the archive", "You’ve staged clips, rerouted viewers and traced an expiry burst. Vale’s Storm Shift takes the archive and Relay B offline together. Which copies can still reach the crowd?", "Campaign complete", "Take the Storm Shift", "storm"];
  }
  if (state.phase === "ready") return state.mission === "expiry"
    ? ["The cached copy has expired", "Send the viewers together. Watch the origin before a fresh copy makes it back to the relay.", "Replay expired", "Send the replay burst", "burst"]
    : ["Relay B’s signal flickers", "Take Relay B offline. Follow the routes as its viewers move to their backup relays.", "Relay B unstable", "Take Relay B offline", "crash"];
  if (state.phase === "cold") return ["Before your dispatch", "Running the same audience against fresh, empty relays so you can compare your choice fairly.", "Measuring cold relays", "Measuring the comparison"];
  if (["starting", "preparing"].includes(state.phase)) return ["Your plan is going live", state.mission === "expiry" ? "A fresh replay copy is arriving. Its expiry clock starts when the relay stores it." : "Fresh relays are starting. Your selected copies are being staged before the audience arrives.", "Preparing relays", "Preparing the mission"];
  if (state.phase === "armed") return state.mission === "expiry"
    ? ["The crowd is gathering", "The viewers are lining up for the same expired replay. Watch the archive when they press play together.", "Burst queued", "Sending the replay burst"]
    : ["The harbor goes quiet", "Your call is queued. Clients will try their backup as soon as the connection drops.", "Outage queued", "Taking Relay B offline"];
  if (state.phase === "incident") return state.mission === "expiry"
    ? ["The crowd presses play", "Every viewer wants the same replay. Each line in the archive trace is a real origin request.", "Burst in flight", "Watching the burst"]
    : ["A city finds another route", "Relay B is down. Every miss on a backup sends another request to the archive.", "Relay B offline", "Observing failover"];
  return [state.mission === "expiry" ? "The replay clock is ticking" : "The first viewers arrive", state.mission === "expiry" ? "The copy is still cached. Wait for its fixed lifetime to end, then you can send the burst." : "The audience is reaching the relays. Watch which requests still travel to the origin.", "Mission is live", "Watching the relays"];
}
function renderChoices() {
  const prep = byId("prep");
  prep.hidden = state.phase !== "briefing" || state.mission === "expiry";
  prep.disabled = commandPending;
  if (clips.dataset.mission !== state.mission) {
    clips.replaceChildren();
    clips.dataset.mission = state.mission;
    for (const [index, option] of state.options.entries()) {
      const label = document.createElement("label");
      label.className = "clip";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.value = option.key;
      box.addEventListener("change", () => {
        if (box.checked) selection.add(option.key);
        else selection.delete(option.key);
        renderChoices();
      });
      const text = document.createElement("span");
      const name = document.createElement("span");
      name.textContent = option.name;
      const detail = document.createElement("small");
      detail.className = "clip-detail";
      detail.textContent = state.mission === "warm"
        ? `${[40, 25, 15, 10, 5, 5][index]}% expected audience`
        : `Backup on Relay ${option.backup === 8001 ? "A" : "C"}`;
      text.append(name, detail);
      label.append(box, text);
      clips.append(label);
    }
  }
  for (const box of clips.querySelectorAll("input")) {
    box.checked = selection.has(box.value);
    box.disabled = commandPending || (!box.checked && selection.size >= state.limit);
  }
  setText("prep-title", missions[state.mission].legend);
  setText("prep-note", missions[state.mission].note);
  setText("budget", `${selection.size} / ${state.limit} clips selected`);
}
function renderAction() {
  if (!state) return;
  const [, , , label, next] = scene();
  setText("action", label);
  action.disabled = commandPending || !next;
  action.hidden = next === "crash" || next === "burst";
  action.classList.toggle("danger", next === "crash");
  relaySwitch.hidden = next !== "crash";
  relaySwitch.disabled = commandPending;
  burstSwitch.hidden = next !== "burst";
  burstSwitch.disabled = commandPending;
  const retry = byId("retry");
  retry.hidden = state.phase !== "complete" || next === "retry";
  retry.disabled = commandPending;
  byId("review-button").hidden = state.phase !== "complete";
  for (const button of document.querySelectorAll("#mission-nav button[data-mission]")) {
    const id = button.dataset.mission;
    button.disabled = commandPending || !isIdle() || !available(id);
    if (id === state.mission) button.setAttribute("aria-current", "step");
    else button.removeAttribute("aria-current");
    button.dataset.complete = Boolean(progress[id]);
    const status = button.querySelector(".mission-status");
    if (status) status.textContent = progress[id] ? "Complete" : available(id) ? "Ready" : "Locked";
  }
}
function updateScene(previous) {
  const [title, dialogue, signal] = scene();
  const mission = missions[state.mission];
  setText("mission-title", mission.title);
  setText("mission-objective", mission.objective);
  document.body.dataset.mission = state.mission;
  setText("chapter-title", title);
  setText("dialogue", `“${dialogue}”`);
  setText("speaker-name", mission.speaker);
  setText("speaker-role", mission.role);
  setText("hint-copy", mission.hint);
  document.querySelector(".scene").dataset.speaker = mission.speaker.toLowerCase();
  setText("signal", signal);
  byId("signal").dataset.alert = ["ready", "armed", "incident", "error"].includes(state.phase);
  byId("world").dataset.phase = state.phase;
  byId("world").dataset.mission = state.mission;
  relays[8002].dataset.alert = state.mission === "outage" && ["ready", "armed"].includes(state.phase);
  if (!reducedMotion.matches && previous) {
    animate(".scene-copy", { opacity: [.5, 1], y: [5, 0], duration: 260, ease: "out(3)" });
    if (state.phase === "incident") animate(".world-art", { opacity: [1, .72, 1], duration: 640, ease: "out(3)" });
  }
}
function addResult(parent, label, value, good = true) {
  const item = document.createElement("li");
  if (!good) item.className = "missed";
  const heading = document.createElement("strong");
  heading.textContent = label;
  const detail = document.createElement("div");
  detail.textContent = value;
  item.append(heading, detail);
  parent.append(item);
}
function renderResult() {
  const end = state.phase === "complete";
  byId("result").hidden = !end;
  byId("medals").hidden = !end;
  byId("diagnosis").hidden = !end || state.mission !== "expiry";
  if (!end) return;
  const result = state.result || {};
  const medals = byId("medals");
  medals.replaceChildren();
  const delivery = state.mission === "warm"
    ? `${state.served} with your plan · ${result.baseline_delivered ?? "—"} with cold relays · ${state.errors} failed`
    : `${state.served} delivered · ${state.errors} failed`;
  addResult(medals, state.errors ? "Some viewers missed the replay" : "Every viewer received the replay", delivery, !state.errors);
  if (state.mission === "warm") {
    addResult(medals, "Audience origin requests", `${result.origin ?? "—"} with your plan · ${result.baseline_origin ?? "—"} with cold relays`);
    addResult(medals, "Cache hits", `${result.hits ?? "—"} with your plan · ${result.baseline_hits ?? "—"} with cold relays`);
    addResult(medals, "Preparation cost", `${state.prep_requests ?? 0} origin requests before the audience arrived`);
    addResult(medals, "Whole-run origin requests", `${(state.prep_requests ?? 0) + (result.origin ?? 0)} including preparation`);
  } else if (state.mission === "outage") {
    addResult(medals, "The backups carried the city", `${state.failovers} reroutes · ${state.backups.length} backup relays used`);
    addResult(medals, "Origin work", `${result.origin ?? state.samples.reduce((sum, item) => sum + item.origin, 0)} audience requests · ${state.prep_requests ?? 0} preparation requests`);
    addResult(medals, "Your backup staging", `${state.staging_requests ?? state.staged.length} extra origin requests for reserve copies`);
    const peak = Math.max(0, ...state.samples.filter(sample => sample.second > state.crash_at).map(sample => sample.origin));
    addResult(medals, peak <= state.goal ? "Origin target met" : "Origin target missed", `${peak} requests in the busiest outage sample · target ${state.goal} or fewer`, peak <= state.goal);
  } else {
    addResult(medals, "Before expiry", `${result.baseline_delivered ?? "—"} delivered · ${result.baseline_hits ?? "—"} cache hits · ${result.baseline_origin ?? "—"} origin requests`);
    addResult(medals, "One replay, a burst of fetches", `${result.origin ?? "—"} origin requests for the replay`);
    const events = result.origin_events || [];
    if (events.length) addResult(medals, "Archive log after burst release", events.map(event => `${event.ms} ms`).join(" · "));
  }
  byId("diagnosis-options").querySelectorAll("input").forEach(input => { input.disabled = diagnosedRun === state.run; });
}
function surface(canvas) {
  const { width, height } = canvas.getBoundingClientRect();
  const ratio = devicePixelRatio || 1;
  if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
  }
  const context = canvas.getContext("2d");
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  return { context, width, height };
}

function drawTraffic() {
  const { context, width, height } = surface(byId("traffic-chart"));
  const samples = state?.samples.slice(-20) ?? [];
  const limit = Math.max(5, ...samples.map(sample => sample.origin));
  const ceiling = Math.ceil(limit / 5) * 5;
  const left = 32;
  const right = width - 14;
  const top = 10;
  const bottom = height - 25;
  const slots = Math.max(state?.mission === "outage" ? 12 : 6, samples.length);
  const slot = (right - left) / slots;
  const y = value => bottom - value / ceiling * (bottom - top);
  context.font = "11px system-ui";
  context.textAlign = "right";
  for (const value of [0, ceiling]) {
    context.beginPath();
    context.moveTo(left, y(value));
    context.lineTo(right, y(value));
    context.strokeStyle = colors["plot-line"];
    context.stroke();
    context.fillStyle = colors.muted;
    context.fillText(value, left - 6, y(value) + 3);
  }
  context.textAlign = "left";
  for (const [index, sample] of samples.entries()) {
    const x = left + index * slot;
    const outage = sample.second === state.crash_at + 1 && state.crash_at !== null;
    if (outage) {
      context.strokeStyle = colors.warning;
      context.setLineDash([3, 4]);
      context.beginPath();
      context.moveTo(x, top);
      context.lineTo(x, bottom);
      context.stroke();
      context.setLineDash([]);
    }
    context.fillStyle = state.crash_at !== null && sample.second > state.crash_at ? colors.warning : colors.mint;
    context.fillRect(x + 1, y(sample.origin), Math.max(1, slot - 3), Math.max(1, bottom - y(sample.origin)));
    if (index === 0 || (index + 1) % 5 === 0) {
      context.fillStyle = colors.muted;
      context.fillText(state.mission === "expiry" ? "Burst" : String(sample.second), x, height - 7);
    }
  }
  if (!samples.length) {
    context.fillStyle = colors.muted;
    context.fillText("Traffic appears when the replay starts.", left + 8, height / 2);
  }
}

function center(element) {
  const node = element.getBoundingClientRect();
  const arena = map.getBoundingClientRect();
  return [node.left + node.width / 2 - arena.left, node.top + node.height / 2 - arena.top];
}

function drawMap() {
  const { context } = surface(byId("routes"));
  const start = center(viewers[0].parentElement);
  const end = center(byId("origin").querySelector(".node-icon"));
  context.lineWidth = 1.25;
  context.globalAlpha = .6;
  for (const node of Object.values(relays)) {
    const middle = center(node.querySelector(".node-icon"));
    context.beginPath();
    context.strokeStyle = colors["map-line"];
    context.setLineDash(node.classList.contains("offline") ? [4, 5] : []);
    context.moveTo(...start);
    context.lineTo(...middle);
    context.lineTo(...end);
    context.stroke();
  }
  context.setLineDash([]);
  for (const route of state?.routes ?? []) {
    if (!route.edge) continue;
    context.beginPath();
    context.strokeStyle = route.rerouted ? colors.warning : colors.mint;
    context.globalAlpha = .78;
    context.lineWidth = 1.65;
    context.moveTo(...center(viewers[route.viewer]));
    context.lineTo(...center(relays[route.edge].querySelector(".node-icon")));
    if (route.cache === "MISS") context.lineTo(...end);
    context.stroke();
  }
  context.globalAlpha = 1;
}

function movePacket(from, to, rerouted, delay = 0) {
  const [x, y] = center(from);
  const [destinationX, destinationY] = center(to);
  const packet = document.createElement("span");
  packet.className = rerouted ? "packet reroute" : "packet";
  packet.setAttribute("aria-hidden", "true");
  packet.style.left = `${x}px`;
  packet.style.top = `${y}px`;
  map.append(packet);
  animate(packet, {
    x: [0, destinationX - x], y: [0, destinationY - y], opacity: [1, .85],
    duration: 220, delay, ease: "out(2)", onComplete: () => packet.remove(),
  });
}

function showDeliveries() {
  const reroute = state.routes.find(route => route.rerouted);
  if (reroute && state.phase === "incident") {
    const clip = state.options.find(option => option.key === reroute.key)?.name ?? reroute.key;
    const backup = reroute.edge === 8001 ? "Relay A" : "Relay C";
    setText("viewer-quote", `${people[reroute.viewer]} · ${clip} arrived through ${backup}.`);
  } else if (["ready", "warming"].includes(state.phase)) {
    setText("viewer-quote", "Luz · “I’ve got the replay. The whole crowd is singing.”");
  }
  for (const viewer of viewers) viewer.removeAttribute("data-result");
  for (const route of state.routes) {
    viewers[route.viewer].dataset.result = route.rerouted ? "reroute" : route.cache;
    if (reducedMotion.matches || !route.edge) continue;
    const viewer = viewers[route.viewer];
    const relay = relays[route.edge].querySelector(".node-icon");
    movePacket(viewer, relay, route.rerouted, route.viewer * 35);
    if (route.cache === "MISS") movePacket(relay, byId("origin").querySelector(".node-icon"), route.rerouted, 230 + route.viewer * 35);
    if (route.rerouted) animate(viewer.querySelector(".sprite"), { y: [0, -5, 0], duration: 320, ease: "out(3)" });
  }
}


function render(next) {
  const previous = state;
  state = next;
  state.mission ||= "warm";
  state.samples ||= [];
  state.routes ||= [];
  state.options ||= [];
  state.backups ||= [];
  state.staged ||= [];
  const changedRun = !previous || previous.run !== next.run || previous.mission !== next.mission;
  const phaseChanged = changedRun || previous.phase !== next.phase;
  const latest = next.samples.at(-1);
  const sampleChanged = changedRun || latest?.second !== previous?.samples.at(-1)?.second;
  const peak = next.samples.length ? Math.max(...next.samples.map(sample => sample.origin)) : null;
  const focused = document.activeElement;
  const hadControlFocus = focused === action || focused === relaySwitch || focused === burstSwitch || focused?.matches("#clips input");
  if (changedRun) {
    selection = new Set(next.staged);
    diagnosedRun = null;
    setText("diagnosis-feedback", "");
    byId("diagnosis-feedback").hidden = true;
    byId("diagnosis-options").querySelectorAll("input").forEach(input => { input.checked = false; });
    history.replaceState(null, "", `/?mission=${next.mission}`);
    byId("mission-hint").open = false;
    for (const packet of map.querySelectorAll(".packet")) packet.remove();
    for (const viewer of viewers) viewer.removeAttribute("data-result");
    setText("viewer-quote", "Jo · “We’re ready for the festival.”");
  }
  if (next.phase === "complete" && next.mission !== "expiry" && phaseChanged) saveProgress();
  if (phaseChanged) {
    updateScene(previous);
    renderResult();
  }
  renderChoices();
  renderAction();
  showError(next.error);
  setText("current", latest?.origin ?? "—");
  setText("peak", peak ?? "—");
  setText("served", next.served);
  setText("failovers", next.prep_requests ?? 0);
  setText("current-label", "Latest sample");
  setText("peak-label", "Highest sample");
  setText("served-label", "Delivered");
  setText("secondary-label", "Preparation");
  byId("traffic-chart").setAttribute("aria-label", latest
    ? `Latest sample ${latest.origin} origin requests. Highest sample ${peak}.`
    : "Origin traffic has not started");
  const offline = next.mission === "outage" && next.crash_at !== null;
  relays[8002].classList.toggle("offline", offline);
  relays[8002].querySelector("small").textContent = offline ? "Offline" : "8002";
  if (latest && sampleChanged) showDeliveries();
  if (next.phase === "complete") setText("viewer-quote", next.errors ? "Kit · “Can we try that again?”" : "Jo · “The replay made it.”");
  if (phaseChanged || sampleChanged) { drawMap(); drawTraffic(); }
  if (phaseChanged && document.activeElement === byId("mission-controls") && !action.disabled) {
    focusPrimary();
  } else if (phaseChanged && hadControlFocus && (focused.hidden || focused.disabled || !focused.getClientRects().length)) {
    byId("mission-controls").focus({ preventScroll: true });
  }
}
function primaryControl() {
  if (!relaySwitch.hidden) return relaySwitch;
  if (!burstSwitch.hidden) return burstSwitch;
  return action;
}
function focusPrimary() {
  const control = primaryControl();
  control.focus({ preventScroll: control === action });
}
async function request(path, options) {
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "The mission could not complete that action.");
  return data;
}
async function command(name, data = {}) {
  if (commandPending) return;
  if (name === "select") {
    requestedMission = null;
    byId("mission-link-status").hidden = true;
  }
  const focused = document.activeElement;
  const keyboardControl = focused?.matches(":focus-visible") &&
    (focused === action || focused === relaySwitch || focused === burstSwitch || focused === byId("retry") || focused?.matches("#mission-nav button"));
  if (keyboardControl) byId("mission-controls").focus({ preventScroll: true });
  commandPending = true;
  actionVersion += 1;
  renderAction();
  renderChoices();
  showError();
  try {
    render(await request(`/api/${name}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
    }));
  } catch (error) {
    showError(error.message);
  } finally {
    commandPending = false;
    renderAction();
    renderChoices();
    if (keyboardControl && document.activeElement === byId("mission-controls") && !action.disabled) {
      focusPrimary();
    }
  }
}
function diagnose() {
  byId("diagnosis-feedback").hidden = false;
  const choice = byId("diagnosis-options").querySelector("input:checked");
  if (!choice) {
    setText("diagnosis-feedback", "Choose an explanation for the burst first.");
    byId("diagnosis-options").querySelector("input")?.focus();
    return;
  }
  if (choice.value !== "duplicate") {
    setText("diagnosis-feedback", choice.value === "eviction"
      ? "There is room in this relay’s cache. Follow two viewers arriving after expiry, before the refreshed copy returns."
      : "The requests all use the same healthy relay. What can each request see while the first origin fetch is still in flight?");
    return;
  }
  diagnosedRun = state.run;
  setText("diagnosis-feedback", "Exactly. Several viewers saw the expired copy before a refresh returned, so each miss fetched the replay. A shared fetch for this key could combine that work.");
  saveProgress();
  updateScene(state);
  renderResult();
  renderAction();
}
action.addEventListener("click", () => {
  const next = scene()[4];
  if (next === "next") {
    const mission = order[order.indexOf(state.mission) + 1];
    command("select", { mission });
  } else if (next === "storm") location.assign("/chaos?drill=overlap");
  else if (next === "diagnose") diagnose();
  else if (next) command(next, next === "start" ? { keys: [...selection] } : {});
});
relaySwitch.addEventListener("click", () => command("crash"));
burstSwitch.addEventListener("click", () => command("burst"));
byId("retry").addEventListener("click", () => command("retry"));
for (const button of document.querySelectorAll("#mission-nav button[data-mission]")) {
  button.addEventListener("click", () => {
    if (available(button.dataset.mission) && isIdle()) command("select", { mission: button.dataset.mission });
  });
}
async function poll() {
  const version = actionVersion;
  try {
    if (!commandPending) {
      const result = await request("/api/state");
      if (version === actionVersion && !commandPending) {
        render(result);
        if (requestedMission) {
          if (requestedMission === state.mission && !["complete", "error"].includes(state.phase)) {
            requestedMission = null;
            byId("mission-link-status").hidden = true;
          }
          else if (isIdle() && available(requestedMission)) await command("select", { mission: requestedMission });
          else {
            setText("mission-link-status", isIdle()
              ? `Complete ${missions[order[order.indexOf(requestedMission) - 1]].title} to unlock ${missions[requestedMission].title}.`
              : `Your current run is still live. ${missions[requestedMission].title} will open when it finishes and is unlocked.`);
            byId("mission-link-status").hidden = false;
          }
        }
      }
    }
  } catch {
    showError("Lost contact with the local mission server. Check the terminal for its address.");
  } finally {
    setTimeout(poll, 325);
  }
}
new ResizeObserver(() => { drawMap(); drawTraffic(); }).observe(map);
new ResizeObserver(drawTraffic).observe(byId("traffic-chart"));
reducedMotion.addEventListener("change", () => {
  if (reducedMotion.matches) for (const packet of map.querySelectorAll(".packet")) packet.remove();
});
poll();
