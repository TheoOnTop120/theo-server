'use strict';

const repositories = require('./repositories');

async function attemptMovieRequest({ database, requestId, transporter, mailTo, mailFrom, siteName, dryRun = false, log = console }) {
  const request = repositories.claimMovieRequestMail(database, requestId);
  if (!request) return { claimed: false, ok: false };

  if (!transporter || !mailTo?.length) {
    repositories.failMovieMail(database, request.id, 'SMTP non configuré', request.mail_attempt_count);
    return { claimed: true, ok: false, status: 'failed' };
  }

  const lines = [
    `Film demandé : ${request.title}${request.year ? ` (${request.year})` : ''}`,
    request.requester_name ? `De la part de : ${request.requester_name}` : 'De la part de : (anonyme)',
    request.requester_email ? `Adresse e-mail : ${request.requester_email}` : 'Adresse e-mail : (non fournie)',
    request.note ? `Précision : ${request.note}` : null,
    `Reçu le : ${new Date(request.created_at).toLocaleString('fr-BE', { timeZone: 'Europe/Brussels' })}`,
  ].filter((line) => line !== null);

  try {
    await transporter.sendMail({
      from: `"${String(siteName).replace(/["\r\n]/g, '')}" <${mailFrom || mailTo[0]}>`,
      to: mailTo,
      subject: `Demande de film : ${request.title}${request.year ? ` (${request.year})` : ''}`,
      text: lines.join('\n'),
      headers: { 'X-Theo-Request-ID': String(request.id) },
    });
    repositories.updateMovieMailStatus(database, request.id, 'sent');
    log.info(dryRun ? '[mail] test réussi, aucun message transmis' : `[mail] demande envoyée : ${request.title}`);
    return { claimed: true, ok: true, status: 'sent' };
  } catch (error) {
    const responseCode = Number.isInteger(error?.responseCode) ? error.responseCode : null;
    const networkCode = /^[A-Z0-9_]{2,32}$/.test(String(error?.code || '')) ? String(error.code) : null;
    const command = /^[A-Z]{2,16}$/.test(String(error?.command || '')) ? String(error.command) : null;
    const message = `SMTP failed${responseCode ? ` (${responseCode})` : ''}${networkCode ? ` [${networkCode}]` : ''}${command ? ` during ${command}` : ''}`;
    const uncertain = error?.command === 'DATA' && !error?.responseCode;
    if (uncertain) {
      repositories.stopAutomaticMovieMailRetries(
        database,
        request.id,
        `Résultat SMTP incertain; vérifier avant nouvelle tentative. ${message}`
      );
    } else {
      repositories.failMovieMail(database, request.id, message, request.mail_attempt_count);
    }
    log.error('[mail] échec:', message);
    return { claimed: true, ok: false, status: uncertain ? 'uncertain' : 'failed' };
  }
}

async function processPendingMovieRequests(options) {
  const pending = repositories.listMovieRequestsForMail(options.database);
  const results = [];
  for (const request of pending) {
    results.push(await attemptMovieRequest({ ...options, requestId: request.id }));
  }
  return results;
}

module.exports = { attemptMovieRequest, processPendingMovieRequests };
