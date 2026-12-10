FROM mysql:8.4@sha256:32e5836cf9530d670b55a27114f647c7d6bca27efacb87b47f83b41e7362c378
# El servidor se inicia como mysql; no utiliza mysqlsh/Python ni el cambio de usuario con gosu.
USER root
RUN microdnf update -y && microdnf remove -y mysql-shell && microdnf clean all && rm -f /usr/local/bin/gosu
USER mysql
