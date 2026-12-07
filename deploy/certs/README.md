# Certificatele TLS pentru deploy/nginx.prod.conf
#
# Fișierele așteptate de nginx (montate read-only din compose):
#
#   deploy/certs/fullchain.pem   — certificatul + lanțul (PEM)
#   deploy/certs/privkey.pem     — cheia privată (PEM, fără parolă)
#
# NU se commit-ează. Directorul are propriul .gitignore; cheile stau doar pe hostul
# de deploy, cu permisiuni 600.
#
# Varianta rapidă pentru LAN (self-signed; browserul va cere excepție o dată):
#
#   openssl req -x509 -newkey rsa:4096 -sha256 -days 825 -nodes \
#     -keyout deploy/certs/privkey.pem \
#     -out deploy/certs/fullchain.pem \
#     -subj "/CN=frigate-monitor.lan" \
#     -addext "subjectAltName=DNS:frigate-monitor.lan,IP:192.168.1.10"
#   chmod 600 deploy/certs/privkey.pem
#
# Recomandat: un CA intern (mkcert, step-ca, pfSense) cu certificat pentru numele
# folosit în browser. HSTS se aplică pe host, deci un certificat greșit ține minte
# eroarea până la expirarea max-age; testează cu un hostname, nu cu IP.
#
# `subjectAltName` trebuie să conțină EXACT numele din bara de adrese
# (ex. frigate-monitor.lan). Un certificat pe alt nume dă NET::ERR_CERT_COMMON_NAME_INVALID.
#
# Reînnoirea: înlocuiește ambele fișiere și rulează
#   docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml exec nginx nginx -s reload
