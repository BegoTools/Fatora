/**
 * Fatora Technical Support — Two-Way Gmail Bridge (Google Apps Script)
 * -----------------------------------------------------------------------------
 * 1. Open https://script.google.com under ahmed.mabrouk.dev@gmail.com -> New project.
 * 2. Paste this file into Code.gs.
 * 3. In Project Settings -> Script Properties, add:
 *      GMAIL_BRIDGE_SECRET    = <strong random secret, same as Supabase secret>
 *      SUPPORT_INBOUND_SECRET = <strong random secret, same as Supabase secret>
 *      SUPABASE_INBOUND_URL   = https://xlbunuzlvnbzmfuhuuna.supabase.co/functions/v1/support-email-inbound
 * 4. Deploy -> New deployment -> Web app (Execute as: Me, Who has access: Anyone).
 *    Copy the Web App URL into Supabase Edge Function secret GMAIL_BRIDGE_WEBHOOK_URL.
 * 5. Triggers -> Add Trigger -> pollSupportReplies -> Time-driven -> Minutes timer -> Every minute.
 */

function doPost(e) {
  try {
    var props = PropertiesService.getScriptProperties();
    var expectedSecret = props.getProperty('GMAIL_BRIDGE_SECRET') || '';
    var data = JSON.parse((e && e.postData && e.postData.contents) || '{}');

    if (!expectedSecret || data.secret !== expectedSecret) {
      return jsonOut({ ok: false, error: 'unauthorized' });
    }

    if (data.action !== 'send_support_email') {
      return jsonOut({ ok: false, error: 'unknown_action' });
    }

    var to = data.to || Session.getActiveUser().getEmail();
    var subject = data.subject || ('[Fatora Support][' + (data.ticketRef || '') + ']');
    var options = {
      htmlBody: data.html || '',
      replyTo: data.replyTo || undefined,
      name: 'Fatora Support',
    };

    var threadId = data.existingThreadId || '';
    if (threadId) {
      try {
        var thread = GmailApp.getThreadById(threadId);
        if (thread) {
          var sentMsg = thread.reply(data.text || '', options);
          markAsSystemSent(sentMsg.getId());
          return jsonOut({ ok: true, threadId: thread.getId() });
        }
      } catch (_err) {
        threadId = '';
      }
    }

    GmailApp.sendEmail(to, subject, data.text || '', options);
    Utilities.sleep(1200);
    var matches = GmailApp.search('subject:"' + subject.replace(/"/g, '') + '"', 0, 1);
    if (matches.length > 0) {
      var firstThread = matches[0];
      var msgs = firstThread.getMessages();
      if (msgs.length > 0) {
        markAsSystemSent(msgs[msgs.length - 1].getId());
      }
      threadId = firstThread.getId();
    }

    return jsonOut({ ok: true, threadId: threadId });
  } catch (err) {
    return jsonOut({ ok: false, error: String(err) });
  }
}

function pollSupportReplies() {
  var props = PropertiesService.getScriptProperties();
  var inboundUrl = props.getProperty('SUPABASE_INBOUND_URL');
  var inboundSecret = props.getProperty('SUPPORT_INBOUND_SECRET');
  if (!inboundUrl || !inboundSecret) return;

  var myEmail = Session.getActiveUser().getEmail().toLowerCase();
  var processedRaw = props.getProperty('PROCESSED_MSG_IDS') || '[]';
  var processed = [];
  try { processed = JSON.parse(processedRaw); } catch (_e) { processed = []; }
  var processedSet = {};
  for (var i = 0; i < processed.length; i++) processedSet[processed[i]] = true;

  var threads = GmailApp.search('subject:"[Fatora Support][FAT-SUP-" newer_than:7d', 0, 20);
  for (var t = 0; t < threads.length; t++) {
    var thread = threads[t];
    var messages = thread.getMessages();
    for (var m = 0; m < messages.length; m++) {
      var msg = messages[m];
      var msgId = msg.getId();
      if (processedSet[msgId]) continue;

      var from = extractAddress(msg.getFrom());
      if (from !== myEmail) {
        processed.push(msgId);
        processedSet[msgId] = true;
        continue;
      }

      var subject = msg.getSubject() || '';
      var refMatch = subject.match(/(FAT-SUP-[A-Z0-9-]+)/i);
      if (!refMatch) continue;

      var plain = msg.getPlainBody() || '';
      // Skip emails generated automatically by Fatora's outbound notifier
      if (plain.indexOf('New Support Ticket — Fatora') !== -1 || plain.indexOf('Support Chat Reply — Fatora') !== -1) {
        processed.push(msgId);
        processedSet[msgId] = true;
        continue;
      }

      var res = UrlFetchApp.fetch(inboundUrl, {
        method: 'post',
        contentType: 'application/json',
        headers: { 'X-Support-Inbound-Secret': inboundSecret },
        payload: JSON.stringify({
          ticketRef: refMatch[1].toUpperCase(),
          subject: subject,
          fromEmail: from,
          body: plain,
          messageId: msgId,
          threadId: thread.getId(),
          senderName: 'الدعم الفني',
        }),
        muteHttpExceptions: true,
      });

      if (res.getResponseCode() >= 200 && res.getResponseCode() < 300) {
        processed.push(msgId);
        processedSet[msgId] = true;
      }
    }
  }

  if (processed.length > 500) {
    processed = processed.slice(processed.length - 500);
  }
  props.setProperty('PROCESSED_MSG_IDS', JSON.stringify(processed));
}

function markAsSystemSent(msgId) {
  if (!msgId) return;
  var props = PropertiesService.getScriptProperties();
  var processedRaw = props.getProperty('PROCESSED_MSG_IDS') || '[]';
  var processed = [];
  try { processed = JSON.parse(processedRaw); } catch (_e) { processed = []; }
  if (processed.indexOf(msgId) === -1) {
    processed.push(msgId);
    if (processed.length > 500) processed = processed.slice(processed.length - 500);
    props.setProperty('PROCESSED_MSG_IDS', JSON.stringify(processed));
  }
}

function extractAddress(fromStr) {
  var m = String(fromStr || '').match(/<([^>]+)>/);
  return (m ? m[1] : String(fromStr || '')).trim().toLowerCase();
}

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
