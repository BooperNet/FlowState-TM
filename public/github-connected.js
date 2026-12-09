// Landing page for the GitHub App flows (OAuth callback and post-install
// setup URL). Tells the FlowState tab that started the flow, then closes.
(function () {
  var MESSAGES = {
    connected: ['GitHub connected', 'You can close this tab and continue in FlowState.'],
    installed: ['FlowState installed on GitHub', 'You can close this tab. FlowState now sees the repositories you picked.'],
    denied: ['GitHub access not granted', 'You declined the authorization. Close this tab to go back.'],
    expired: ['Sign-in link expired', 'Close this tab and choose Connect GitHub again.'],
    failed: ['Could not connect GitHub', 'Something went wrong. Close this tab and try again.'],
  };
  var status = new URLSearchParams(location.search).get('status');
  // GitHub's post-install redirect carries setup_action instead of status.
  if (!status && new URLSearchParams(location.search).get('setup_action')) status = 'installed';
  var msg = MESSAGES[status] || MESSAGES.failed;
  document.getElementById('title').textContent = msg[0];
  document.getElementById('detail').textContent = msg[1];
  if ('BroadcastChannel' in window) new BroadcastChannel('flowstate-github').postMessage({ status: status || 'failed' });
  if (status === 'connected' || status === 'installed') setTimeout(function () { window.close(); }, 1500);
})();
