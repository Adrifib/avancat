# Població fictícia de demostració

`backend/population.py` crea, en arrencar el servidor real (no en els tests que passen una base de dades pròpia), una comunitat fictícia perquè l’app i la web pro tinguin vida:

- **30 pacients** (`DEMO-PAC01` … `DEMO-PAC30`) amb perfils variats (diagnòstic, sensibilitat a la calor, fatiga basal, ciutat, interessos), unes 6 setmanes de diari, episodis (10 brots amb signes de crisi i pseudobrots per calor), prediccions confirmades i informes setmanals i de crisi generats a partir del seu propi diari.
- **7 pacients d’altres malalties** (`DEMO-MAL01` … `DEMO-MAL07`: Alzheimer, Parkinson, ELA, Huntington, Duchenne, miastènia gravis i atròfia muscular espinal, per aquest ordre), un per malaltia (`profile.disease`), amb 3 dies de diari, un professional existent i dos missatges de xat. Sense brots, predicció ni fòrum, i amb noms d’usuari que no revelen la malaltia.
- **10 professionals verificats** (neurologia, infermeria, fisioteràpia i psicologia), amb contacte de centre fictici. Entren a `/pro/` amb el seu nom d’usuari (`neuro_vidal`, `infermeria_em_bosch`, `fisio_costa`…).
- **Relacions N:M** (algunes pendents), amb xats coherents als dos costats: el missatge de brot cita els signes reals de l’episodi i arriba després que comenci; el comentari setmanal del neuròleg cita la fatiga mitjana real de l’informe de la setmana anterior. Peticions de medicació en diversos estats i informes antics marcats com a llegits només pels professionals que hi tenen permís.
- **Fòrum**: fils i respostes segons els interessos de cada pacient, experiències de brot després del brot, i consells al canal de professionals. Tots els pacients hi han publicat.

Tot és fictici i marcat com a tal: sense noms reals, DNI, correus ni fotos de persones. És determinista (llavor fixa) i les dates són relatives al dia d’avui. La contrasenya de tots els comptes és `demo1234`.

A més, `dr.mijo` (contrasenya `mijomijo`) és un neuròleg fictici verificat amb 4 pacients associats (`lluna_mar`, `pol_runner`, `aina.tarda`, `marc_bcn`) i un xat inicial amb cadascun. Es crea també en una BD ja poblada en el següent arrencada (`EXTRA_PROFESSIONALS` a `backend/population.py`).

- Desactivar-la: `DEMA_SEED_POPULATION=0`.
- És idempotent: només crea el que falta, també sobre una base ja poblada.
- Tests: `tests/test_disease_population.py` (recompte i reinici) i `tests/test_population.py` (volum, rols, informes = diari, coherència temporal i clínica dels xats, fòrum, permisos de lectura, login i mateix xat vist pel pacient i pel professional).
- Volum: la creació triga menys d’1 s; entrar com a pacient o professional i obrir un canal del fòrum triga menys d’1,2 s en local.
