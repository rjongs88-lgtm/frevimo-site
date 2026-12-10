// 프레비모 AI 사무실: 방 9개 × AI 3명 + 돌아다니는 총괄 AI 3명 = 30명
(function () {
  const TEAMS = [
    { name: "기획팀", tint: "#fff1d6", ais: [
      { n: "주제 AI", ask: "요즘 뜨는 주제 찾아 줘요", work: "잘 되는 주제 찾는 중", done: "주제 후보 골랐어요" },
      { n: "리서치 AI", ask: "조회수 높은 영상 살펴봐요", work: "조회수 높은 영상 살펴보는 중", done: "잘 된 영상 정리 끝" },
      { n: "대본 AI", ask: "대본 써 줄래요?", work: "대본 쓰는 중", done: "대본 다 썼어요" } ] },
    { name: "컷편집팀", tint: "#dcecff", ais: [
      { n: "말실수 AI", ask: "말 더듬은 곳 찾아 줘요", work: "말 더듬은 곳 찾는 중", done: "말실수 다 잘랐어요" },
      { n: "빈틈 AI", ask: "조용한 곳 잘라 줘요", work: "조용한 곳 자르는 중", done: "빈틈 다 붙였어요" },
      { n: "순서 AI", ask: "이야기 순서 엮어 줘요", work: "장면 순서 엮는 중", done: "순서 맞췄어요" } ] },
    { name: "자막팀", tint: "#ffe3ee", ais: [
      { n: "받아쓰기 AI", ask: "말을 글로 옮겨 줘요", work: "말을 글로 옮기는 중", done: "받아쓰기 끝" },
      { n: "줄나눔 AI", ask: "자막 읽기 좋게 끊어 줘요", work: "자막 줄 나누는 중", done: "자막 줄 나눴어요" },
      { n: "자막모양 AI", ask: "쇼츠 자막 모양 입혀 줘요", work: "자막 모양 입히는 중", done: "자막 넣었어요" } ] },
    { name: "B롤팀", tint: "#e2f6e4", ais: [
      { n: "그림 AI", ask: "이 장면에 넣을 그림 부탁해요", work: "넣을 그림 만드는 중", done: "그림 넣었어요" },
      { n: "영상 AI", ask: "자료 영상 만들어 줘요", work: "자료 영상 만드는 중", done: "자료 영상 넣었어요" },
      { n: "모션 AI", ask: "움직이는 그래픽 얹어 줘요", work: "움직이는 그래픽 만드는 중", done: "그래픽 얹었어요" } ] },
    { name: "소리팀", tint: "#ece3ff", ais: [
      { n: "효과음 AI", ask: "효과음 넣어 줘요", work: "효과음 고르는 중", done: "효과음 넣었어요" },
      { n: "음악 AI", ask: "배경 음악 깔아 줘요", work: "배경 음악 맞추는 중", done: "음악 깔았어요" },
      { n: "소리크기 AI", ask: "소리 크기 맞춰 줘요", work: "소리 크기 맞추는 중", done: "소리 크기 맞췄어요" } ] },
    { name: "색보정팀", tint: "#ffe9dc", ais: [
      { n: "색맞춤 AI", ask: "두 카메라 색 맞춰 줘요", work: "카메라 색 맞추는 중", done: "색 맞췄어요" },
      { n: "밝기 AI", ask: "어두운 장면 밝혀 줘요", work: "밝기 손보는 중", done: "밝기 맞췄어요" },
      { n: "배경 AI", ask: "배경 바꿔 줄래요?", work: "배경 바꾸는 중", done: "배경 바꿨어요" } ] },
    { name: "화면팀", tint: "#dbf4f6", ais: [
      { n: "모자이크 AI", ask: "지나가는 얼굴 가려 줘요", work: "얼굴 가리는 중", done: "모자이크 했어요" },
      { n: "얼굴찾기 AI", ask: "말하는 사람 찾아 줘요", work: "말하는 사람 찾는 중", done: "얼굴 찾았어요" },
      { n: "화면틀 AI", ask: "세로 화면에 맞춰 줘요", work: "화면 틀 맞추는 중", done: "세로 화면 완성" } ] },
    { name: "쇼츠팀", tint: "#fff6c9", ais: [
      { n: "하이라이트 AI", ask: "재밌는 대목 골라 줘요", work: "재밌는 대목 고르는 중", done: "대목 골랐어요" },
      { n: "첫마디 AI", ask: "첫 3초 문구 써 줘요", work: "첫 3초 문구 쓰는 중", done: "첫마디 넣었어요" },
      { n: "장면전환 AI", ask: "컷마다 부드럽게 넘겨 줘요", work: "장면 전환 넣는 중", done: "전환 넣었어요" } ] },
    { name: "검수팀", tint: "#e6e9f5", ais: [
      { n: "빈화면 AI", ask: "빈 화면 있는지 봐 줘요", work: "빈 화면 찾는 중", done: "빈 화면 없어요" },
      { n: "오타 AI", ask: "자막 오타 봐 줄래요?", work: "자막 오타 보는 중", done: "오타 고쳤어요" },
      { n: "내보내기 AI", ask: "영상으로 뽑아 줘요", work: "영상으로 뽑는 중", done: "내보내기 끝" } ] },
  ];
  const REQUESTS = [
    "말 더듬은 곳이랑 조용한 곳 잘라 줘", "쇼츠 자막 넣어 줘", "컷마다 0.3초 디졸브 넣어 줘",
    "두 카메라 색 맞춰 줘", "이 영상으로 쇼츠 만들어 줘", "지나가는 사람 얼굴 가려 줘",
    "어울리는 효과음 넣어 줘", "설명하는 곳에 그림 넣어 줘",
  ];
  const CHAIR_X = [26.0, 50.1, 74.2];
  const SCREEN_X = [19.7, 43.9, 68.0];
  const SIT_TYPES = 12, LEAD_TYPES = 3, LEADS = 3;
  const base = (document.currentScript && document.currentScript.dataset.base) || "office/";
  const root = document.getElementById("office");
  if (!root) return;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const rnd = (a, b) => a + Math.random() * (b - a);
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const el = (tag, cls, parent) => { const e = document.createElement(tag); if (cls) e.className = cls; if (parent) parent.appendChild(e); return e; };

  root.innerHTML = "";
  const top = el("div", "office-top", root);
  el("span", "live", top).textContent = "지금 일하는 중";
  const req = el("span", "req", top);
  el("span", "count", top).textContent = "AI " + (TEAMS.length * 3 + LEADS) + "명";
  // 하늘 → 건물(옥상 · 층층이 방 · 1층 입구) 순서로 쌓아 한 건물로 보이게
  const sky = el("div", "sky", root);
  for (let c = 0; c < 4; c++) el("span", "cloud c" + c, sky);
  const building = el("div", "building", sky);
  const roof = el("div", "roof", building);
  const roofImg = el("img", "", roof); roofImg.src = base + "roof.png"; roofImg.alt = "";
  const sign = el("div", "sign", roof); sign.innerHTML = "<b>frevimo<i>.</i></b><span>AI 편집 스튜디오</span>";
  const grid = el("div", "rooms", building);
  const groundImg = el("img", "ground", building); groundImg.src = base + "ground.jpg"; groundImg.alt = "";
  const logEl = document.getElementById("office-log") || el("ul", "office-log", root);

  function log(team, text) {
    const li = document.createElement("li");
    const b = document.createElement("b"); b.textContent = team; li.appendChild(b);
    li.appendChild(document.createTextNode(text));
    logEl.insertBefore(li, logEl.firstChild);
    while (logEl.children.length > 4) logEl.removeChild(logEl.lastChild);
  }

  const rooms = TEAMS.map((team, r) => {
    const room = el("div", "room", grid);
    const bg = el("img", "bg", room); bg.src = base + "room.jpg"; bg.alt = ""; bg.loading = "lazy";
    el("div", "tint", room).style.background = team.tint;
    const sitters = team.ais.map((ai, d) => {
      const sc = el("div", "screen", room); sc.style.left = SCREEN_X[d] + "%";
      for (let k = 0; k < 4; k++) el("i", "", sc).style.animationDelay = -rnd(0, 3) + "s";
      const type = (((r * 3 + d) * 5) % SIT_TYPES) + 1;
      const box = el("div", "sit work", room); box.style.left = CHAIR_X[d] + "%";
      const img = el("img", "", box); img.alt = ""; img.src = base + "w" + type + "_b.png";
      img.style.animationDelay = -rnd(0, 0.9) + "s";
      const tag = el("div", "of-tag busy", room); tag.textContent = ai.n;
      tag.style.left = CHAIR_X[d] + "%"; tag.style.top = (d === 1 ? 22.5 : 26.5) + "%";
      const bubble = el("div", "bubble", room); bubble.style.left = CHAIR_X[d] + "%"; bubble.style.top = "21%";
      const s = { ai, box, img, tag, bubble, type, busy: false, face(p) { img.src = base + "w" + type + "_" + p + ".png"; box.classList.toggle("work", p === "b"); } };
      return s;
    });
    el("div", "plate", room).textContent = team.name;
    const doing = el("div", "doing", room); doing.textContent = pick(team.ais).work + "…";
    return { team, room, sitters, doing, taken: false };
  });

  // 그림 미리 받아 두기 (돌아볼 때 깜빡이지 않게)
  for (let t = 1; t <= SIT_TYPES; t++) for (const p of ["f", "h"]) { const i = new Image(); i.src = base + "w" + t + "_" + p + ".png"; }

  function say(bubble, text, ms) {
    bubble.textContent = text; bubble.classList.add("on");
    return sleep(ms).then(() => bubble.classList.remove("on"));
  }
  function hop(s) { s.box.classList.remove("hop"); void s.box.offsetWidth; s.box.classList.add("hop"); }

  // 걷기: 한 자세를 0.13초씩, 방 너비의 17%를 1초에
  function walk(lead, from, to) {
    return new Promise((resolve) => {
      const dir = to > from ? 1 : -1, dist = Math.abs(to - from), dur = (dist / 17) * 1000;
      lead.node.classList.toggle("flip", dir < 0);
      const cycle = [2, 1, 3, 1]; let t0 = null;
      function tick(t) {
        if (t0 === null) t0 = t;
        const k = Math.min(1, (t - t0) / dur);
        lead.node.style.left = from + (to - from) * k + "%";
        const step = Math.floor((t - t0) / 130);
        lead.img.src = lead.src(cycle[step % 4]);
        lead.img.style.transform = (dir < 0 ? "scaleX(-1) " : "") + "translateY(" + (step % 2 ? -1.6 : 0) + "%)";
        if (k < 1) requestAnimationFrame(tick);
        else { lead.img.src = lead.src(1); lead.img.style.transform = dir < 0 ? "scaleX(-1)" : ""; resolve(); }
      }
      requestAnimationFrame(tick);
    });
  }

  async function leadLoop(idx) {
    const type = (idx % LEAD_TYPES) + 1;
    const lead = { src: (p) => base + "k" + type + "_" + p + ".png" };
    for (let p = 1; p <= 4; p++) { const i = new Image(); i.src = lead.src(p); }
    await sleep(600 + idx * 1500);
    for (;;) {
      const free = rooms.filter((r) => !r.taken);
      if (!free.length) { await sleep(500); continue; }
      const R = pick(free); R.taken = true;
      const d = Math.floor(Math.random() * 3), s = R.sitters[d]; s.busy = true;
      const fromLeft = Math.random() < 0.5;
      const node = el("div", "of-walker", R.room); el("div", "shadow", node);
      const img = el("img", "", node); img.alt = ""; img.src = lead.src(1);
      const tag = el("div", "of-tag talk", node); tag.textContent = "총괄 AI"; tag.style.left = "50%"; tag.style.top = "-3%";
      const bubble = el("div", "bubble", R.room); bubble.style.top = "40%";
      lead.node = node; lead.img = img;
      const stop = CHAIR_X[d] + (fromLeft ? -11.5 : 11.5);
      await walk(lead, fromLeft ? -9 : 109, stop);
      // 묻기 → 뒤돌아봄 → 대답 → 다시 일
      img.src = lead.src(4); bubble.style.left = stop + "%";
      const asking = say(bubble, s.ai.ask, 1900);
      await sleep(450);
      s.face("f"); hop(s); s.tag.className = "of-tag talk";
      await asking;
      img.src = lead.src(1);
      s.face("h"); hop(s);
      await say(s.bubble, "네, 맡겨 주세요!", 1300);
      s.face("b"); s.tag.className = "of-tag busy"; s.busy = false;
      R.doing.textContent = s.ai.work + "…";
      log(R.team.name, s.ai.n + " · " + s.ai.work);
      await walk(lead, stop, fromLeft ? 109 : -9);
      node.remove(); bubble.remove(); R.taken = false;
      await sleep(rnd(700, 2200));
    }
  }

  // 일을 끝낸 AI가 스스로 돌아보며 알림
  async function doneLoop() {
    await sleep(2500);
    for (;;) {
      const R = pick(rooms), s = pick(R.sitters);
      if (!s.busy) {
        s.busy = true;
        s.face("h"); hop(s); s.tag.className = "of-tag";
        R.doing.textContent = s.ai.done;
        log(R.team.name, s.ai.n + " · " + s.ai.done);
        await say(s.bubble, s.ai.done + "!", 1600);
        s.face("b"); s.tag.className = "of-tag busy"; s.busy = false;
      }
      await sleep(rnd(1400, 3000));
    }
  }

  async function requestLoop() {
    let i = 0;
    for (;;) {
      req.innerHTML = ""; const b = document.createElement("b"); b.textContent = "들어온 말"; req.appendChild(b);
      req.appendChild(document.createTextNode("“" + REQUESTS[i % REQUESTS.length] + "”")); i++;
      await sleep(5200);
    }
  }

  for (let i = 0; i < LEADS; i++) leadLoop(i);
  doneLoop(); requestLoop();
})();
