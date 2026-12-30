(function () {
  "use strict";
  // Both values are public by design; access is enforced by database rules.
  var API = "https://pxnqywtgoxeaumkiisad.supabase.co";
  var KEY = "sb_publishable_vwrr5mKs8txt9L0etwNIyw_71Ce7GX7";
  var byId = function (id) { return document.getElementById(id); };
  var params = new URLSearchParams(location.hash.slice(1) || location.search.slice(1));
  var token = params.get("access_token");
  var type = params.get("type");
  // Take the sign-in token out of the address bar and browser history.
  history.replaceState(null, "", location.pathname);

  function show(title, intro, install) {
    byId("title").textContent = title;
    byId("intro").textContent = intro;
    byId("install").hidden = !install;
  }
  function api(path, options) {
    return fetch(API + "/auth/v1/" + path, {
      method: options.method,
      headers: { apikey: KEY, Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: options.body ? JSON.stringify(options.body) : undefined
    }).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (data) {
        if (!response.ok) throw new Error(data.msg || data.message || data.error_description || "Something went wrong. Please try again.");
        return data;
      });
    });
  }
  function endSession() { return api("logout?scope=local", { method: "POST" }).catch(function () {}); }
  var expired = "This link has expired or was already used. In the app, choose Sign in, enter your email, and tap “Forgot your password, or never set one?” to get a new link.";

  if (params.get("error") || params.get("error_code")) { show("This link no longer works", expired, true); return; }
  if (!token) { show("Tsins Agar accounts", "Open the link in your email to finish setting up your account.", true); return; }
  if (type !== "invite" && type !== "recovery") {
    endSession();
    show("Your email is confirmed", "Go back to the app and continue. If you are asked, sign in with the password you chose.", true);
    return;
  }

  api("user", { method: "GET" }).then(function (user) {
    byId("email").textContent = user.email;
    byId("username").value = user.email;
    byId("password-form").hidden = false;
    show(type === "invite" ? "You’re invited" : "Choose a new password",
      type === "invite" ? "Your partner wants to share their pregnancy timeline with you. Choose a password to create your account." : "Enter a new password for your account.", false);
  }).catch(function () { show("This link no longer works", expired, true); });

  byId("password-form").addEventListener("submit", function (event) {
    event.preventDefault();
    var password = byId("password").value;
    var error = byId("form-error");
    error.textContent = "";
    if (password.length < 8) { error.textContent = "Use at least 8 characters."; return; }
    if (password !== byId("repeat").value) { error.textContent = "The two passwords do not match."; return; }
    byId("save").disabled = true;
    api("user", { method: "PUT", body: { password: password } }).then(function () {
      byId("password-form").reset();
      byId("password-form").hidden = true;
      show("Your password is saved", type === "invite" ? "Now install the app and sign in to see the pregnancy you were invited to." : "Go back to the app and sign in with your new password.", true);
      return endSession();
    }).catch(function (problem) {
      error.textContent = problem.message;
    }).then(function () { byId("save").disabled = false; });
  });
})();
