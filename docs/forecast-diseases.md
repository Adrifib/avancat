# Previsió per patologia

L’esclerosi múltiple (EM) conserva el model existent, la línia basal personal i el senyal `recent_crisis`. Els perfils antics sense codi de patologia segueixen el circuit d’EM. Per a Alzheimer, Parkinson, ELA, Huntington, Duchenne, miastènia gravis i atròfia muscular espinal, el servei descriu canvis en el diari individual amb els símptomes de cada catàleg. [Evidència i abast per patologia](patologies-evidencia.md)

## Càlcul

Per a cada símptoma ordinal del catàleg de la patologia, el servei compara tres períodes segons la data local de la persona.

- La referència és la mediana d’almenys set dies entre fa 7 i 90 dies, sense els dies marcats amb empitjorament.
- El període recent inclou avui i els dos dies anteriors. Cal tenir una resposta d’avui i almenys una altra.
- El període anterior inclou de fa 3 a 6 dies. Calen dues respostes com a mínim.

La persistència és la mitjana dels excessos positius sobre la referència en el període recent. La tendència és l’augment de la mitjana recent respecte a l’anterior, amb un mínim de zero. Per a una escala de 0 a 3, cada símptoma rep 100 × (2 × persistència + tendència) / 9 punts. L’índex és el màxim arrodonit. Es mostren fins a tres factors positius. Les contribucions no se sumen.

Un zero és una resposta vàlida. Els valors absents queden sense valorar, també quan s’ha marcat només «com sempre». La cobertura és la fracció dels últims set dies amb almenys un símptoma del catàleg registrat. El càlcul es basa en l’historial del diari i prescindeix de la resta del perfil, del temps meteorològic i dels episodis. La meteorologia es pot mostrar al giny segons el consentiment vigent. El càlcul inclou només dies passats o presents amb creació i darrera edició disponibles en el moment de l’emissió. Els registres antics sense patologia es filtren pel catàleg actual. Si un perfil canvia de patologia, el diari antic no sempre permet atribuir a una patologia els símptomes que els dos catàlegs comparteixen.

Si cap símptoma compleix els mínims, el servei retorna `insufficient` i `score: null`, sense finestra nova. Amb dades suficients retorna `preliminary` i un índex experimental de canvi de 0 a 100 identificat amb `score_kind: "index"` i `model_source: "personal_diary"`. Un zero representa l’absència de canvi positiu en els símptomes valorables amb aquesta regla. En ambdós casos `episode_types` és buit i `type_scope` és `unavailable`.

## Finestres i confirmacions

La primera emissió suficient congela l’índex, els factors i les dades derivades en una finestra de 24 hores amb inici inclòs i final exclòs. Les finestres d’una mateixa persona no se solapen, encara que canviï de patologia. El seguiment i les confirmacions de l’API pertanyen a la patologia de la finestra. L’exportació personal conserva l’historial de totes les seves finestres.

Des del tancament, la persona pot indicar si va percebre empitjorament, corregir la resposta o retirar-la. Aquestes confirmacions serveixen per a l’avaluació futura de l’índex. Queden fora del càlcul i de l’ajust d’EM. El servei deixa la confirmació pendent quan no hi ha una resposta explícita.

## Validació i límits

Les proves de `tests/test_disease_forecast.py` cobreixen les vuit patologies, l’aïllament per persona, els registres editats després del tall i l’ús d’etiquetes posteriors a l’emissió. Executa-les amb `python3 -m unittest discover -s tests -p 'test_disease_forecast.py'`.

Els períodes i els pesos són decisions del prototip pendents de validació clínica. La granularitat diària pot perdre fluctuacions dins d’un mateix dia. Per avaluar-ne la utilitat prospectiva caldria congelar la primera emissió, separar les persones i els períodes, comparar l’índex amb el nivell habitual i amb una regla de persistència, i mesurar per patologia la cobertura, les abstencions, els falsos avisos i la disponibilitat de confirmacions. L’associació amb empitjoraments futurs i qualsevol interpretació probabilística requeririen validació independent.
