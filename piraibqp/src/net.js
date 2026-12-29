// fetch() that also works where a school, office or antivirus program checks secure connections with its own
// certificate: Node trusts only its own list, so on a certificate error the ones this computer trusts (what the
// browser uses) are added, once, and the request is made again.
import tls from "node:tls";

let added = false;
const CERT = /CERT|UNABLE_TO_(GET|VERIFY)|SELF_SIGNED/;

export async function request(url, options) {
  try {
    return await fetch(url, options);
  } catch (e) {
    if (added || !CERT.test(String(e?.cause?.code || "")) || !tls.setDefaultCACertificates) throw e;
    added = true;
    tls.setDefaultCACertificates([...tls.getCACertificates("default"), ...tls.getCACertificates("system")]);
    return fetch(url, options);
  }
}
