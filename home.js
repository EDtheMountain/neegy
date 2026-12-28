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

  // ---------- trailer ----------
  //
  // Without this script the video is a plain player with controls. With it, the
  // trailer loops silently while on screen and the button restarts it with
  // sound. Nothing is downloaded until the section is close to view.
  function setupTrailer() {
    var video = document.getElementById("trailerVideo");
    var button = document.getElementById("trailerSound");
    if (!video || !button || !window.IntersectionObserver) return;

    var net = navigator.connection || {};
    var calm = net.saveData || matchMedia("(prefers-reduced-motion: reduce)").matches;
    var watching = false; // true while someone is watching with sound

    if (innerWidth * (window.devicePixelRatio || 1) > 1400 && !net.saveData) {
      video.src = "/assets/web/trailer/neegy-trailer-1080.mp4?v=2";
    }

    function ambient() {
      watching = false;
      video.controls = false;
      video.muted = true;
      video.loop = true;
      button.hidden = false;
    }
    function play() {
      var p = video.play();
      if (p) p.catch(function () { /* autoplay refused: the poster and button remain */ });
    }

    ambient();
    button.addEventListener("click", function () {
      watching = true;
      button.hidden = true;
      video.loop = false;
      video.muted = false;
      video.controls = true;
      video.currentTime = 0;
      play();
      video.focus();
    });
    video.addEventListener("ended", function () {
      ambient();
      if (!calm) play();
    });

    new IntersectionObserver(function (entries) {
      var entry = entries[entries.length - 1];
      if (watching) {
        // someone listening may scroll a little; stop only once it is gone
        if (!entry.isIntersecting) video.pause();
      } else if (entry.intersectionRatio < 0.25) {
        video.pause();
      } else if (!calm) {
        play();
      }
    }, { threshold: [0, 0.25] }).observe(video);
  }

  setupTrailer();

})();
