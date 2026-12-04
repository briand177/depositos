# Para Claude

- Todo en español rioplatense. En esta PC Python es `py`.

## GitHub siempre al día (Brian, 4/12/2026)

Se trabaja desde la PC; la notebook es solo para viajes o momentos puntuales, y se
sincroniza por GitHub. Por eso, en este proyecto y en los relacionados (Automatizacion,
Bot Depositos, Debit Cargas, depositos):

- **Al empezar:** `git fetch` y `git status` en el repo que se va a tocar. Si hay algo
  para bajar, `git pull` antes de editar nada. (Si `PAGOS.bat` está corriendo y el pull
  trae cambios a un `.bat`, esperar a que termine.)
- **Al terminar cada cambio:** commit y push enseguida, sin preguntar. Nunca dejar
  cambios sin subir al cerrar el turno.
- Nunca se suben `privado/`, `PRIVADO/` ni respaldos con claves (ver `.gitignore`).
