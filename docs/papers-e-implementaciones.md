# Papers e implementaciones para BitsXLaMarató 2026

**Propuesta para el equipo.** Empezaría por **Plan Better, Research Better**. Con el caso sintético del reto se puede comparar una agenda sencilla con una optimizada, cancelar un recurso en directo y explicar por qué una cita se mueve o queda bloqueada. Para un proyecto centrado en imagen elegiría **MuscleDecode**. Para trabajar con series temporales reales, **Demà, millor** tiene un conjunto público con registros de fatiga. [Enunciados oficiales](https://www.fib.upc.edu/ca/la-marato)

| Reto | Demo inicial | Dato que permite evaluarla |
| --- | --- | --- |
| Plan Better, Research Better | Agenda válida, cancelación y reparación explicada | Protocolos y disponibilidades sintéticos del reto |
| MuscleDecode | Visor e informe de fracción grasa por grupo muscular | Resonancias Dixon con máscaras manuales y mapas de grasa |
| Demà, millor | Pronóstico personal de fatiga y diario de costes | Registros de fatiga con fecha y hora |
| ELA | Evolución nutricional y respiratoria a lo largo de las visitas | Mediciones longitudinales y, para pronosticar eventos, fechas verificadas |

## Plan Better, Research Better

### Papers de partida

- **Deglise-Hawkinson et al. (2020).** CAPTAIN planifica la capacidad de varios estudios con ventanas por visita y recursos compartidos. Podemos representar cada protocolo como una secuencia de visitas con días permitidos respecto a una fecha de referencia y comprobar su viabilidad completa al asignar la primera cita. [Access Planning and Resource Coordination for Clinical Research Operations](https://pmc.ncbi.nlm.nih.gov/articles/PMC7540938/)
- **Apergi et al. (2020).** Su modelo de cardiología busca reducir desplazamientos y espera al coordinar varias citas. Podemos contabilizar días distintos en el hospital y minutos entre pruebas, respetando sus dependencias. [An optimization model for multi-appointment scheduling in an outpatient cardiology setting](https://pure.psu.edu/en/publications/an-optimization-model-for-multi-appointment-scheduling-in-an-outp/)
- **Dodaro et al. (2021).** Reprograman sesiones de quimioterapia ante indisponibilidad o cambios de régimen y penalizan el impacto sobre el calendario existente. Podemos dar prioridad a conservar citas confirmadas y minimizar después cuánto se desplazan las que cambian. [An ASP-based Solution to the Chemotherapy Treatment Scheduling problem](https://arxiv.org/abs/2108.02637)
- **Junker (2004).** QuickXplain identifica grupos de restricciones que juntos impiden una solución. Podemos explicar un bloqueo con las reglas concretas que lo producen, como la ventana de una visita, la disponibilidad de su sala y una prueba previa obligatoria. [QUICKXPLAIN](https://cdn.aaai.org/AAAI/2004/AAAI04-027.pdf)
- **Pham et al. (2026).** Combinan planificación hospitalaria reactiva con simulación de eventos discretos. Podemos aplicar la idea de evaluación a retrasos, cancelaciones y cierres de sala, repitiendo el mismo conjunto de incidentes para cada estrategia. [Walk-In Multi-Stage Patient Flow Scheduling](https://arxiv.org/abs/2607.21198)

### Dos papers adicionales del área

1. **Grunow, Günther y Yang (2004).** Modelan la asignación del personal entre estudios y tareas. Añadiría un segundo ensayo y exigiría que las pruebas tengan simultáneamente sala y personal cualificado. La demo puede mostrar cómo una ausencia afecta a ambos protocolos. Mediría el tiempo de espera del ensayo con menos huecos compatibles además de la espera global. [Development of a decision support model for scheduling clinical studies and assigning medical personnel](https://orbit.dtu.dk/en/publications/development-of-a-decision-support-model-for-scheduling-clinical-s/)
2. **Lopes et al. (2026).** Comparan CP-SAT con una estrategia constructiva guiada por un modelo neuronal para agendas diagnósticas. Podemos trasladar ese diseño y ejecutar el mismo conjunto de casos con CP-SAT y con una regla rápida que dé prioridad a las visitas con menos huecos factibles. Mediríamos cobertura del protocolo, espera y tiempo de cálculo. [Constraint Programming and Neural-Inspired Optimization for Hospital Diagnostic Examination Scheduling](https://ai.jmir.org/2026/1/e97738/)

### Un paper de robótica

**Sharon et al. (2015).** En *Conflict-Based Search*, las colisiones entre rutas generan ramas que restringen a distintos agentes. En la agenda, un choque por la misma sala puede abrir dos alternativas, como reservar ese tramo para una visita o para la otra, y volver a resolver el grupo afectado. Es una opción de reparación local que se puede comparar con recalcular toda la agenda. Si el grupo local resulta demasiado pequeño, se amplía antes de declarar bloqueado el caso completo. [Conflict-based search for optimal multi-agent pathfinding](https://doi.org/10.1016/j.artint.2014.11.006)

### Implementación y prueba

**Primera versión.** Cargar un protocolo con ventanas, precedencias, salas y disponibilidad. Generar una agenda con CP-SAT. Cancelar un recurso y producir el listado de cambios. Añadir un caso que sea imposible y verificar que el sistema explica el conflicto. Un resultado sin resolver por límite de tiempo se muestra como pendiente de resolución.

**Combinación ampliada.** CAPTAIN orienta el formato del protocolo, Dodaro la reparación y QuickXplain la explicación del bloqueo. Pham y Sharon aportan, respectivamente, el banco de imprevistos y la reparación local. Comparar el primer hueco compatible, la reoptimización completa y la reparación local con las mismas entradas y semillas. Registrar días de visita, minutos de espera, citas movidas y visitas sin solución. Un validador independiente comprueba ventanas, recursos y precedencias en todas las agendas.

## MuscleDecode

### Papers de partida

- **Schlaeger et al. (2018).** MyoSegmenTUM incluye mapas de fracción grasa y contornos manuales de cuatro grupos por muslo. Con un caso se puede comprobar que el visor carga los volúmenes y que la medición usa el interior de la máscara. El conjunto incluye adultos sanos y adultos con enfermedades neuromusculares. [MyoSegmenTUM](https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0198200) · [Caso P001](https://osf.io/download/duxv6/?view_only=c2c980c17b3a40fca35d088a3cdd83e2)
- **Baudin et al. (2025).** Proponen un ciclo de anotación y refinamiento para entrenar un nnU-Net con pocas resonancias etiquetadas. El modelo publicado permite probar la segmentación sobre una secuencia compatible y revisar manualmente los contornos con peor ajuste. [A Minimal Annotation Pipeline for Deep Learning Segmentation of Skeletal Muscles](https://doi.org/10.1002/nbm.70066) · [MuSeg](https://github.com/fabianbalsiger/museg-ai)
- **Huysmans et al. (2023).** Cuantifican la fracción grasa volumétrica por músculo con resonancias Dixon y segmentación 3D. Podemos mostrar la media dentro del contorno, el volumen y la diferencia entre lados cuando ambos estén disponibles. [Automated MRI quantification of volumetric per-muscle fat fractions](https://doi.org/10.3389/fneur.2023.1200727)
- **Żur et al. (2026, preprint).** MUSCAT describe la geometría y conectividad de la grasa intramuscular. Una adaptación acotada es mostrar su distribución por tercios del músculo y el tamaño del mayor foco conectado, junto al porcentaje global. [MRI-based Deep Radiomic Phenotyping of Neuromuscular Disorders](https://arxiv.org/abs/2608.24415)

### Dos papers adicionales del área

1. **Colglazier et al. (2026).** SegmentAnyMuscle segmenta tejido muscular en distintas regiones anatómicas y secuencias de resonancia. Podemos usarlo para proponer una región muscular global en una imagen T1 y cotejarla con la unión de las máscaras de referencia que cubran esa misma región. Para nombrar músculos individuales harían falta etiquetas anatómicas específicas. [SegmentAnyMuscle](https://scholars.duke.edu/publication/1919320)
2. **Verdú-Díaz et al. (2025).** Myo-Guide compara patrones de afectación descritos por músculo y lado. Podemos adoptar esa representación en el informe. Ordenar los grupos por la fracción grasa medida, conservar el lado y mostrar qué regiones quedaron sin medir. Si Vall d’Hebron proporciona puntuaciones clínicas, añadirlas como un campo revisable con su escala y su origen. [Myo-Guide](https://doi.org/10.1002/jcsm.13815)

### Un paper de ciencia de materiales

**Robins et al. (2016).** Usan homología persistente en micro-TC para estudiar cómo se conectan regiones de materiales porosos al variar un umbral. Podemos adaptar la pregunta al mapa Dixon, recorriendo varios umbrales de grasa dentro de cada máscara y mostrando cuánto se mantiene el foco principal. Combina bien con MUSCAT y permite comparar dos regiones con una media similar. La estabilidad del descriptor se puede probar con mapas sintéticos y contornos manuales a la misma resolución espacial. [Percolating length scales from topological persistence analysis of micro-CT images of porous materials](https://doi.org/10.1002/2015WR017937)

### Implementación y prueba

**Primera versión.** Abrir un caso Dixon, superponer sus máscaras, calcular la fracción grasa por grupo y generar un informe que lleve al corte correspondiente. Para las pruebas de segmentación, cotejar contornos de la misma región y con el mismo conjunto anatómico. Medir solapamiento Dice y error absoluto de fracción grasa en puntos porcentuales.

**Combinación ampliada.** Añadir el perfil espacial de MUSCAT, el análisis por umbrales de Robins y la estructura por músculo y lado de Myo-Guide. Comparar los patrones sobre un caso cuyo contorno se pueda corregir manualmente. El resultado actual sería una demo descriptiva en adultos. La validación en la población del reto requiere resonancias pediátricas anonimizadas con referencia clínica. Para T1 convencional, mostrar la medición de señal en su escala correspondiente. La fracción grasa cuantitativa se calcula sobre mapas adecuados.

## Demà, millor

La [guía de evidencia de Demà, millor](dema-millor-guia-evidencia.md) amplía el diseño accesible, los incentivos, la meteorología, la evaluación del pronóstico, los costes y la privacidad.

### Papers de partida

- **Powell et al. (2017).** Usan evaluaciones momentáneas para estudiar cómo varía la fatiga a lo largo del día. Podemos tomar un registro breve a horas comparables y conservar la hora junto al valor. [Tracking daily fatigue fluctuations in multiple sclerosis](https://pmc.ncbi.nlm.nih.gov/articles/PMC5613039/)
- **Moebus et al. (2024).** Usan modelos aditivos para relacionar fatiga percibida con actividad, sueño y otras señales. Podemos probar un modelo interpretable con el historial disponible a la hora de emitir un pronóstico para el día siguiente. Esa predicción a 24 horas sería un experimento propio. [Meaningful digital biomarkers derived from wearable sensors](https://pmc.ncbi.nlm.nih.gov/articles/PMC10867654/)
- **Xu y Xie (2023).** Proponen intervalos de predicción conformales para series temporales. Con suficientes observaciones, podemos calibrar un rango con errores previos y medir su cobertura y anchura en días posteriores. [Sequential Predictive Conformal Inference for Time Series](https://proceedings.mlr.press/v202/xu23r.html)
- **Oreja-Guevara et al. (2017).** El estudio español recoge consumo de recursos y cuidados informales. Podemos trasladar sus categorías a un diario que distinga gasto pagado, horas de cuidado y el estado de cada ayuda solicitada. [New insights into the burden and costs of multiple sclerosis in Europe — Results for Spain](https://journals.sagepub.com/doi/10.1177/1352458517708672)

### Dos papers adicionales del área

1. **Kratz et al. (2019).** Estudian asociaciones temporales entre actividad y síntomas dentro de una misma persona. La relación entre actividad y fatiga varía según la hora. Podemos usar la actividad de las últimas horas, su diferencia respecto a lo habitual para esa persona y la hora del día. En el visor se mostrarían asociaciones observadas en ese historial. [Daily Temporal Associations Between Physical Activity and Symptoms in Multiple Sclerosis](https://academic.oup.com/abm/article/53/1/98/4985545)
2. **Sharma et al. (2025).** Estudian por separado la intensidad de la fatiga y su interferencia con la vida diaria. Podemos recoger ambas con dos preguntas y mostrar su evolución semanal. El conjunto abierto de Gashi permite empezar con intensidad mediante `fatigueVAS.csv`. Para evaluar un pronóstico de interferencia hace falta recoger esa segunda variable. [Determining minimal clinically important differences in ecological momentary assessment measures of fatigue](https://doi.org/10.1007/s11136-025-03948-5) · [Datos en Zenodo](https://zenodo.org/records/10497826)

### Un paper de previsión eléctrica

**Ben Taieb y Hyndman (2014).** Combinan temperatura, calendario e historial para predecir demanda eléctrica con *gradient boosting*. Podemos adaptar la construcción de variables y comparar un modelo aditivo con uno de árboles que incluya actividad reciente, hora, día de la semana y previsión meteorológica conocida al emitir el pronóstico. Medir cuánto cambia el error al añadir meteorología, con el mismo corte temporal en ambos modelos. [A gradient boosting approach to the Kaggle load forecasting competition](https://robjhyndman.com/publications/kaggleloadforecasting/)

### Implementación y prueba

**Primera versión.** Después del registro diario, predecir la intensidad a una hora o franja fija del día siguiente. Comparar con el último registro en esa franja y con la media móvil personal. Entrenar con días anteriores y evaluar en días posteriores. Para medir si funciona en personas nuevas, reservar también participantes completos. Mostrar error absoluto medio y número de días evaluables.

**Combinación ampliada.** Kratz y Powell orientan qué medir y cuándo. Moebus aporta un modelo interpretable, Ben Taieb y Hyndman un modelo para comparar y Xu y Xie un método para cuantificar incertidumbre. Como módulo de producto, el diario de costes puede mostrar gastos y horas de cuidado junto a las fechas de solicitud y resolución de ayuda.

## ELA — gastrostomía y función respiratoria

### Papers de partida

- **Lizio et al. (2026).** Modelan la ocurrencia de gastrostomía en los seis meses posteriores a una evaluación. Podemos usar el horizonte de seis meses y las variables estudiadas como referencia para formular una tarea de investigación. [Development and validation of predictive models for 6-month gastrostomy timing in amyotrophic lateral sclerosis](https://doi.org/10.1136/bmjno-2025-001336)
- **Ackrivo et al. (2019).** Desarrollan un modelo para insuficiencia respiratoria o muerte. Podemos inspirarnos en cómo definen y validan ese desenlace y documentar con precisión qué evento representa cada curva del prototipo. [Development of a prognostic model of respiratory insufficiency or death in amyotrophic lateral sclerosis](https://pmc.ncbi.nlm.nih.gov/articles/PMC6684229/)
- **Van Houwelingen (2007).** En *landmarking*, cada punto de actualización usa el historial acumulado hasta esa fecha. Podemos tratar cada visita como un nuevo punto de predicción y probar cómo cambia la trayectoria al añadir información. [Dynamic Prediction by Landmarking in Event History Analysis](https://doi.org/10.1111/j.1467-9469.2006.00529.x)

### Dos papers adicionales del área

1. **Atassi et al. (2014).** Describen PRO-ACT, que reúne datos longitudinales armonizados de ensayos de ELA. Si hay acceso, podemos construir una tabla por persona y visita, alinear el tiempo a la primera observación y explorar peso, función y capacidad respiratoria. El enunciado plantea aproximar hitos a partir de medidas de función y respiración. Mostrad cada indicador derivado con su propia definición. Validar la predicción de un procedimiento requiere conocer su fecha real. [The PRO-ACT database](https://doi.org/10.1212/WNL.0000000000000951) · [Enunciado y datos del reto](https://www.fib.upc.edu/ca/la-marato)
2. **Weinreich et al. (2025).** Comparan modelos de tiempo hasta evento y los validan en varias cohortes retrospectivas. El estudio predice un criterio de necesidad basado en pérdida de peso, así que sirve para diseñar una evaluación de tiempo hasta un desenlace definido de antemano. Si conseguimos etiquetas, podemos comparar un modelo sencillo con otro que use la pendiente reciente del peso y la función respiratoria. [Optimised machine learning for time-to-event prediction applied to timing of gastrostomy in ALS](https://pmc.ncbi.nlm.nih.gov/articles/PMC12547709/)

### Un paper de ingeniería aeronáutica

**Saxena et al. (2008).** Simulan series de sensores de motores con trayectorias de degradación diferentes para evaluar pronósticos. Podemos trasladar el diseño de pruebas al panel. Crear trayectorias sintéticas con deterioro rápido, lento y visitas ausentes, y mostrar al sistema solo el historial disponible en cada visita. Sirve para comprobar que la actualización y la visualización reaccionan bien incluso con información incompleta. [Damage Propagation Modeling for Aircraft Engine Run-to-Failure Simulation](https://c3.ndc.nasa.gov/dashlink/static/media/publication/2008_IEEEPHM_CMAPPSDamagePropagation.pdf)

### Implementación y prueba

**Primera versión.** Mostrar dos gráficas sincronizadas, una de peso y otra de capacidad respiratoria, con unidades y valores ausentes visibles. Reproducir la incorporación de una nueva visita y mostrar cómo cambia la proyección en casos de prueba.

**Combinación ampliada.** Lizio y Ackrivo orientan dos desenlaces distintos, Van Houwelingen propone cómo actualizarlos y Saxena cómo probar la actualización con historiales parciales. Si se consiguen fechas fiables, dividir los datos por paciente, distinguir seguimiento incompleto de ausencia de evento y evaluar la calibración a seis meses además de la discriminación. Los casos simulados sirven para probar el comportamiento del prototipo.
