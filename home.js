// Homepage behaviour: the play button adapts to who you are.
//
// Deliberately dependency-free and non-blocking — nothing here is required for
// the page to be readable, so a failed request or an old browser costs a nicer
// button label, never the content.

(function () {
  "use strict";

  // ---------- play button ----------
  //
  // Four states, because sending someone to a sign-in page that cannot work is
  // worse than not offering it:
  //   signed in           -> straight to the dashboard
  //   backend, signed out -> sign in with X, which lands on the dashboard after
  //   no backend, but the -> send them to the host that does run the server,
  //   game host answers      so they get the real game rather than a stub
  //   nothing answers     -> play as a guest against bots

  // Where the Node server actually lives. This matters because neegy.life is
  // currently a STATIC deploy of this branch: the pages are all there, but
  // there is no process behind them, so sign-in, real matches and the Upgrades
  // panel cannot work on that origin. Rather than hand visitors a game with
  // its multiplayer quietly switched off, the button points at the host that
  // does run it.
  //
  // Self-correcting: the moment this domain is attached to the Web App,
  // /api/me answers here, the branch below never fires, and everything stays
  // on one origin. Nothing to remember to undo.
  var GAME_HOST = "https://chocolate-gull-388433.hostingersite.com";

  var buttons = [
    { btn: document.getElementById("playBtn"), label: document.getElementById("playLabel") },
    { btn: document.getElementById("playBtn2"), label: document.getElementById("playLabel2") },
  ].filter(function (b) { return b.btn && b.label; });

  var note = document.getElementById("ctaNote");

  function setPlay(href, text, noteText) {
    buttons.forEach(function (b) {
      b.btn.setAttribute("href", href);
      b.label.textContent = text;
    });
    if (note && noteText) note.textContent = noteText;
  }

  function resolvePlayState() {
    // Same positive-handshake test the game uses: only our own backend answers
    // /api/me with a `player` key. A static host's 404 page can be JSON too, so
    // checking the content type is not enough.
    fetch("/api/me", { credentials: "same-origin", headers: { Accept: "application/json" } })
      .then(function (res) {
        if (!res.ok) throw new Error("no backend");
        return res.json();
      })
      .then(function (body) {
        if (!body || !Object.prototype.hasOwnProperty.call(body, "player")) throw new Error("no backend");
        if (body.player && body.player.handle) {
          setPlay(
            "/arena3d/dashboard.html",
            "Enter the arena",
            "Signed in as @" + body.player.handle + " — " + (body.player.xp || 0) + " XP banked."
          );
        } else {
          setPlay(
            "/auth/x/login",
            "Sign in with X to play",
            "Your X handle becomes your name on the leaderboard."
          );
        }
      })
      .catch(function () {
        // No backend on this origin. If we are already on the game host then
        // its server really is down, and a guest bot match is the honest
        // offer; otherwise send them where the server lives.
        if (location.origin === GAME_HOST) {
          setPlay(
            "/arena3d/dashboard.html",
            "Play as guest",
            "Sign-in is offline right now — you can still play against bots."
          );
          return;
        }
        setPlay(
          GAME_HOST + "/arena3d/dashboard.html",
          "Enter the arena",
          "Live 1v1, 3v3 and 5v5 matches, X sign-in and upgrades."
        );
      });
  }

  resolvePlayState();

  // ---------- support addresses ----------
  document.querySelectorAll("[data-copy]").forEach(function (btn) {
    var code = document.getElementById(btn.getAttribute("data-copy"));
    var timer = 0;
    function say(text) {
      btn.textContent = text;
      clearTimeout(timer);
      timer = setTimeout(function () { btn.textContent = "Copy"; }, 2000);
    }
    // no clipboard access: select the address so it can be copied by hand
    function selectIt() {
      window.getSelection().selectAllChildren(code);
      say("Selected");
    }
    btn.addEventListener("click", function () {
      if (!navigator.clipboard) return selectIt();
      navigator.clipboard.writeText(code.textContent.trim()).then(function () { say("Copied"); }, selectIt);
    });
  });

  // ---------- hero background and trailer ----------
  //
  // Both are extras: without this script the hero shows a still and the
  // trailer button is a link to the video file.
  var DIR = "/assets/web/trailer/";
  var net = navigator.connection || {};
  var hero = document.getElementById("heroVideo");
  var pauseBtn = document.getElementById("heroPause");
  var onScreen = true;
  var trailerIsOpen = false;
  // Someone who asked for less motion or less data starts on the still, and
  // can still press play.
  var paused = !!net.saveData || matchMedia("(prefers-reduced-motion: reduce)").matches;

  function syncHero() {
    pauseBtn.classList.toggle("paused", paused);
    pauseBtn.setAttribute("aria-label", (paused ? "Play" : "Pause") + " background video");
    if (paused || !onScreen || trailerIsOpen) {
      hero.pause();
      return;
    }
    if (!hero.getAttribute("src")) pickHeroFile();
    var p = hero.play();
    if (p) p.catch(function () { /* autoplay refused: the still remains */ });
  }

  var upright = matchMedia("(max-aspect-ratio: 1/1)");
  function pickHeroFile() {
    hero.src = DIR + (upright.matches ? "hero-tall" : "hero-wide") + ".mp4?v=3";
  }

  if (hero && pauseBtn) {
    hero.muted = true; // iOS checks the property, not only the attribute
    hero.addEventListener("playing", function () { hero.classList.add("on"); });
    pauseBtn.hidden = false;
    pauseBtn.addEventListener("click", function () { paused = !paused; syncHero(); });
    if (upright.addEventListener) {
      upright.addEventListener("change", function () {
        if (!hero.getAttribute("src")) return;
        hero.classList.remove("on");
        pickHeroFile();
        syncHero();
      });
    }
    if (window.IntersectionObserver) {
      new IntersectionObserver(function (entries) {
        onScreen = entries[entries.length - 1].isIntersecting;
        syncHero();
      }).observe(hero);
    }
    syncHero();
  }

  var box = document.getElementById("trailerBox");
  var opener = document.getElementById("trailerOpen");
  var trailer = document.getElementById("trailerVideo");
  if (box && opener && trailer && box.showModal) {
    opener.addEventListener("click", function (e) {
      if (e.ctrlKey || e.metaKey || e.shiftKey) return; // new tab, as asked
      e.preventDefault();
      if (!trailer.getAttribute("src")) {
        var big = innerWidth * (window.devicePixelRatio || 1) > 1400 && !net.saveData;
        trailer.src = DIR + (big ? "neegy-trailer-1080" : "neegy-trailer-720") + ".mp4?v=4";
      }
      trailerIsOpen = true;
      if (hero && pauseBtn) syncHero();
      box.showModal();
      trailer.currentTime = 0;
      var p = trailer.play();
      if (p) p.catch(function () { /* the controls are there */ });
    });
    document.getElementById("trailerClose").addEventListener("click", function () { box.close(); });
    box.addEventListener("click", function (e) { if (e.target === box) box.close(); });
    trailer.addEventListener("ended", function () { if (!document.fullscreenElement) box.close(); });
    box.addEventListener("close", function () {
      trailer.pause();
      trailerIsOpen = false;
      if (hero && pauseBtn) syncHero();
    });
  }

})();
