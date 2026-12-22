import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { DOMParser } from '@xmldom/xmldom';
import { SignedXml } from 'xml-crypto';
import { escapeHTML } from '../public/article-content.js';

export function samlTestIdentityProvider(directory, generateKeys = true) {
  const keyFile = join(directory, 'fixture-key.pem');
  const certFile = join(directory, 'fixture-cert.pem');
  if (generateKeys) execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-sha256', '-nodes', '-days', '2',
    '-subj', '/CN=PlentyChat Test Identity Provider', '-keyout', keyFile, '-out', certFile], { stdio: 'ignore' });
  const privateKey = readFileSync(keyFile);
  const certificate = readFileSync(certFile, 'utf8');
  const issuer = 'urn:bettercom:test-idp';

  function request(authUrl) {
    const url = new URL(authUrl);
    const text = inflateRawSync(Buffer.from(url.searchParams.get('SAMLRequest'), 'base64')).toString('utf8');
    const element = new DOMParser().parseFromString(text, 'application/xml').documentElement;
    return { id: element.getAttribute('ID'), callback: element.getAttribute('AssertionConsumerServiceURL'),
      audience: element.getElementsByTagNameNS('urn:oasis:names:tc:SAML:2.0:assertion', 'Issuer')[0].textContent,
      state: url.searchParams.get('RelayState') };
  }

  function response(pending, name, override = {}) {
    const { now = Date.now(), issuer: signingIssuer = issuer, destination = pending.callback, recipient = pending.callback,
      audience = pending.audience, requestId = pending.id, expires = now + 120_000, assertionId = '_' + randomUUID() } = override;
    const atom = value => escapeHTML(String(value));
    const date = value => new Date(value).toISOString();
    const xml = `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_${randomUUID()}" Version="2.0"
      IssueInstant="${date(now)}" Destination="${atom(destination)}" InResponseTo="${atom(requestId)}"><saml:Issuer>${atom(signingIssuer)}</saml:Issuer>
      <samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>
      <saml:Assertion ID="${atom(assertionId)}" Version="2.0" IssueInstant="${date(now)}"><saml:Issuer>${atom(signingIssuer)}</saml:Issuer>
        <saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:2.0:nameid-format:persistent">${atom(name)}</saml:NameID>
          <saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer">
            <saml:SubjectConfirmationData InResponseTo="${atom(requestId)}" Recipient="${atom(recipient)}" NotOnOrAfter="${date(expires)}"/>
          </saml:SubjectConfirmation></saml:Subject>
        <saml:Conditions NotBefore="${date(now - 1000)}" NotOnOrAfter="${date(expires)}">
          <saml:AudienceRestriction><saml:Audience>${atom(audience)}</saml:Audience></saml:AudienceRestriction>
        </saml:Conditions>
        <saml:AuthnStatement AuthnInstant="${date(now)}" SessionIndex="_${randomUUID()}">
          <saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext>
        </saml:AuthnStatement>
      </saml:Assertion></samlp:Response>`;
    const signer = new SignedXml({ privateKey, canonicalizationAlgorithm: 'http://www.w3.org/2001/10/xml-exc-c14n#',
      signatureAlgorithm: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256' });
    const root = "/*[local-name()='Response']";
    signer.addReference({ xpath: root, digestAlgorithm: 'http://www.w3.org/2001/04/xmlenc#sha256',
      transforms: ['http://www.w3.org/2000/09/xmldsig#enveloped-signature', 'http://www.w3.org/2001/10/xml-exc-c14n#'] });
    signer.computeSignature(xml, { location: { reference: root + "/*[local-name()='Issuer']", action: 'after' } });
    return Buffer.from(signer.getSignedXml()).toString('base64');
  }

  return { issuer, certificate, request, response };
}
