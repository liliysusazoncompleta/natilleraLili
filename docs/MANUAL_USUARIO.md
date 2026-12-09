# Manual de usuario

## Ingreso

1. Abra el frontend.
2. Inicie sesión con una cuenta activa.
3. Los administradores pueden crear, modificar y cerrar información.
4. Los socios pueden consultar su información correspondiente.

## Centro de ayuda

- Abra **Ayuda** en el menú lateral. En un celular, primero abra el menú con el botón superior.
- Escriba una pregunta, por ejemplo «¿cómo consulto mis deudas?», y pulse **Buscar respuesta**. Seleccione una de las guías relacionadas para ver los pasos y una pantalla ilustrativa. También puede elegir una pregunta frecuente sin buscar.
- Las respuestas provienen de guías preparadas dentro de la aplicación, no de inteligencia artificial. Si no encuentra una respuesta, pruebe otras palabras o consulte al administrador. No introduzca contraseñas ni información personal en el buscador.
- Las guías y sus enlaces dependen del rol y de los permisos de consulta. Si los permisos no se pueden cargar, se muestran solo las guías generales y puede seleccionar **Reintentar**. Las ilustraciones no son pantallas reales ni contienen datos de socios.

## Usuarios y contraseña

- En **Usuarios > Crear usuario**, el administrador asigna una contraseña temporal de al menos 8 caracteres (máximo 72 bytes). No es obligatorio asociar un perfil de socio al crear la cuenta.
- Para vincular posteriormente un perfil existente, edite el usuario socio y selecciónelo en **Perfil de socio asociado**. Un perfil ya vinculado a otra cuenta no se puede asignar.
- Un socio sin perfil asociado puede iniciar sesión y cambiar su contraseña, pero no puede consultar información financiera hasta que el administrador vincule su perfil.
- En **Mi perfil > Cambiar contraseña**, ingrese la contraseña actual y la nueva dos veces. Después de guardarla, inicie sesión nuevamente con la nueva contraseña. No se obliga a cambiarla en el primer ingreso.
- El cambio revoca los tokens de renovación de la cuenta. Los tokens de acceso ya emitidos pueden seguir siendo válidos hasta su vencimiento (15 minutos por defecto).

## Operación diaria

- En **Ayuda**, todos los usuarios pueden consultar el contacto de la propietaria. El nombre, teléfono, ubicación, estado del software y número telefónico de llamada se administran mediante las variables de entorno `APP_OWNER_NAME`, `APP_OWNER_PHONE`, `APP_OWNER_LOCATION`, `APP_OWNER_STATUS` y `APP_OWNER_TEL`; para actualizar estos datos, cambie los parámetros del backend y reinícielo. En móviles aparece el botón **Llamar**.

- Registre aportes desde Ahorros.
- En **Ahorros**, los socios consultan por año de vigencia. Se selecciona inicialmente su vigencia actual y también pueden elegir años anteriores en los que tengan movimientos; el total y los movimientos se actualizan juntos. El administrador conserva los filtros globales.
- En **Vigencias**, indique el año, la frecuencia de recaudo (cada 15 o cada 30 días), la fecha de inicio, la fecha límite del último pago y los porcentajes de comisión para actividades, préstamos y rifas (de 0 % a 100 %). Las fechas deben estar dentro del año elegido; la configuración no crea pagos automáticamente. Puede editar una vigencia para cambiar estos datos. La comisión de rifas aplica a sorteos futuros; los sorteos cerrados conservan su comisión original.
- Al crear un ahorro, seleccione la vigencia y el socio para ver la fecha de su último ahorro registrado en esa vigencia.
- La comisión de actividades se calcula sobre los ingresos brutos de las actividades y sus ventas; la comisión de préstamos, sobre los intereses generados que estén disponibles al cierre (recaudados o recuperados mediante descuentos). La vista previa y la nota guardada en la liquidación detallan porcentajes, bases e importes. Si una comisión de actividades supera la ganancia disponible, se bloquea el cierre y no se descuenta de los ahorros.
- En **Ahorros**, el administrador puede modificar la fecha y la observación de un registro; el día mostrado corresponde al día seleccionado, sin desfase por zona horaria.
- En **Préstamos > Nuevo registro**, seleccione el tipo de deudor y una vigencia abierta. Para un socio, seleccione al socio deudor; para un particular, registre su nombre y elija el socio avalista activo de esa vigencia. Ingrese el monto y la tasa mensual acordada, que puede ser distinta del 5 % o 10 %.
- Indique los días transcurridos desde el desembolso para el primer interés. Por ejemplo, cinco días después del 10 de enero es el 15 de enero; los siguientes intereses se generan mensualmente a partir de esa fecha. Consulte tanto los intereses generados como los pendientes en la lista de préstamos.
- Use **Modificar** para corregir las condiciones antes de que haya pagos o intereses causados. Después solo se pueden cambiar observaciones, mientras la vigencia esté abierta. Los préstamos anteriores mantienen su calendario original si no se modifica expresamente.
- El saldo del préstamo particular aparece como **Préstamo avalado** en las deudas del socio avalista. Los pagos reducen el saldo; si queda pendiente en la liquidación, se aplican los descuentos de préstamos vigentes. Los préstamos históricos se conservan.
- Registre abonos de préstamos desde **Pagos > Nuevo pago**.
- En **Deudas**, el total abonado de cada préstamo es la suma de sus pagos registrados no anulados, incluidos los descuentos contabilizados como pago. Si aparece un aviso de diferencia histórica, solicite revisar los movimientos; el sistema no inventa pagos faltantes.
- Cree una actividad desde **Actividades**, indique el valor individual a pagar y use **Registrar participantes** para seleccionar a los socios activos de la vigencia.
- Registre uno o varios abonos por cada participante. La pantalla informa el valor a pagar, el total abonado, el saldo y el estado de pago; no se puede abonar más que el saldo pendiente.
- Edite la actividad mientras la vigencia esté abierta. No se puede disminuir el costo individual por debajo de un abono recibido ni retirar participantes con abonos registrados.
- Las ganancias netas positivas se asignan solo a quienes participaron, por partes iguales y sin ponderar sus ahorros. Los centavos sobrantes se asignan para conservar el total exacto. El saldo pendiente del costo no elimina el derecho a ganancias.
- La tabla de Actividades muestra ingresos y gastos directos, ganancia de actividad, ganancia de ventas y ganancia total consolidada. El total usa la misma fórmula que Dashboard, vista previa, liquidación y reportes: ingresos directos menos gastos directos, más ingresos de ventas menos costos de productos.
- El administrador puede usar **Cerrar Actividad** después de revisar participantes, saldos de participantes y ventas y la conciliación de ganancias. Confirme además que todos los ingresos y gastos están registrados y agregue observaciones si corresponde. Una actividad cerrada queda disponible para consulta, pero no permite modificar la actividad, participantes, pagos, productos, ventas ni abonos; el cierre y sus totales quedan auditados.
- En **Actividades > Ventas > Administrar productos**, registre por anticipado cada producto y su precio unitario; el costo unitario es opcional y, si se deja vacío, se toma como cero. Para registrar una venta, seleccione el socio y producto e ingrese la cantidad y el abono inicial; el valor adquirido se calcula automáticamente. Al modificar un producto, las ventas anteriores conservan sus precios y costos.
- En **Ventas** de la actividad registre cada producto vendido, su cantidad, costo y precio unitarios, el socio comprador y, si corresponde, un abono inicial. Un comprador puede no ser participante; registrar participantes no genera compras.
- Un socio puede abrir **Ventas** en una actividad para consultar solo sus propias compras, su fecha, producto, cantidad, precio, total, estado y observaciones de abonos, además del total comprado y el saldo pendiente. Si no tiene compras, se muestra un mensaje informativo; la consulta nunca revela ventas de otros socios.
- Las ventas y sus costos se suman automáticamente a los otros ingresos y costos de la actividad para calcular las ganancias, incluso si hay saldo pendiente. No vuelva a incluirlos en los campos generales. Solo se pueden modificar mientras la actividad y la vigencia estén abiertas; el comprador no se modifica.
- Registre abonos posteriores desde **Ventas**, incluso después del cierre. Los saldos aparecen en **Deudas y cartera**, por socio y con el producto y la actividad como concepto. Los saldos de ventas no se descuentan automáticamente en la liquidación y permanecen pendientes hasta abonarse.
- Configure el valor y las fechas de Rifas mensuales; registre la fecha real del pago. Un pago en o antes de la fecha y hora del sorteo permite participar; uno posterior queda como **Pago fuera de plazo** y no participa, aunque el pago permanece registrado como ingreso de la natillera.
- En una vigencia abierta, vuelva a **Configurar valor y calendario** para agregar sorteos o modificar fechas abiertas. Un nuevo valor solo aplica a sorteos agregados; las cuotas existentes no cambian. El administrador puede consultar el recaudo y reparto estimados antes del cierre y los valores reales después.
- Cierre cada sorteo en su fecha programada o después y registre el número ganador. Antes del cierre, revise la lista de pagos tardíos. Para cada socio sin decisión previa, elija si se incluye en la liquidación anual de esa vigencia; la decisión se guarda en auditoría y se reutiliza en los sorteos siguientes. Si un pago se registró por error, anúlelo antes de cerrar el sorteo.
- Los socios con pago tardío nunca pueden ser ganadores. Si no hubo ganador y el administrador eligió **Incluir**, reciben una parte igual del reparto entre socios; si hubo ganador, no reciben el premio. La decisión no cambia el pago registrado ni recalcula sorteos ya cerrados. Un sorteo cerrado puede reabrirse con motivo mientras la vigencia permita correcciones; la distribución anterior queda auditada.
- Cree una vigencia antes de iniciar el año.

## Liquidación

1. Como administrador, abra **Liquidaciones**, seleccione la vigencia y pulse **Calcular vista previa**. La consulta actualiza los intereses causados, pero no aplica descuentos ni cierra la vigencia.
2. Revise por socio el ahorro incluido en la liquidación, ganancias de actividades, intereses de préstamos, premios y repartos de rifas, comisiones, descuentos, saldos pendientes y valor a entregar. Las ganancias de actividades corresponden a sus participantes. Los socios excluidos por decisión de pago tardío aparecen identificados y no reciben ahorro ni ganancias en esa liquidación; sus pagos y movimientos históricos no se eliminan. Los intereses se reparten según el ahorro, incluidos los cobrados mediante descuentos en el mismo cierre.
3. El 3 % anual para socios administradores se descuenta de las ganancias de actividades e intereses. Las distribuciones de rifas cerradas se suman al destinatario tal como quedaron registradas, incluida la comisión mensual, sin calcularla de nuevo.
4. Las cuotas de rifa impagas se descuentan primero de las ganancias y luego del ahorro; después se descuentan los préstamos. Si no alcanza, el saldo queda pendiente. Los saldos de actividades y ventas se muestran en la vista previa y no se descuentan automáticamente.
5. Si hay un aviso de sorteos abiertos, decida si desea cerrarlos antes de liquidar: las distribuciones que no existen al cierre no se incluirán. Si hay bloqueos, revise los registros indicados. Una comisión de rifa asignada a un administrador exige que su usuario esté vinculado a un socio activo de la vigencia; puede vincularlo desde **Usuarios > Editar**. En una rifa histórica sin distribuciones ni recaudo registrado, se suma el premio al ganador registrado; otros casos históricos con valor sin distribuciones requieren revisión administrativa. Los préstamos pendientes de otra vigencia deben pagarse por separado antes de liquidar para evitar contabilizar sus intereses dos veces.
6. Descargue la vista previa como PDF o Excel si necesita conservarla para aprobación. Pulse **Liquidar vigencia** para guardar el cálculo en estado pendiente de aprobación; todavía no se aplican descuentos ni se cierra la vigencia. El administrador puede **Reabrir liquidación**, indicando el motivo, para eliminar el cálculo provisional, corregir movimientos y generarlo de nuevo.
7. Cuando los resultados hayan sido validados, pulse **Cerrar vigencia** y confirme. En ese momento se aplican los movimientos contables y el cierre es definitivo desde la aplicación. El cierre vuelve a validar que los saldos coincidan con el cálculo aprobado. Los socios solo consultan sus liquidaciones y campos permitidos.

La API exige primero `GET /api/liquidaciones/:vigenciaId/preview` y después `POST /api/liquidaciones/:vigenciaId` con el `fingerprint` recibido. La vista previa se descarga desde `/api/liquidaciones/:vigenciaId/preview/export?format=pdf|excel`; la reapertura requiere motivo y solo está permitida mientras el estado sea **Liquidada pendiente de aprobación**. `POST /api/liquidaciones/:vigenciaId/cerrar` ejecuta la contabilización final. Las liquidaciones históricas cerradas no se reabren.

En el Dashboard, el valor a entregar solo se muestra para una vigencia seleccionada y ya liquidada. Antes del cierre, consulte la estimación detallada en **Liquidaciones**; para el socio, las ganancias y el valor registrado aparecen una vez liquidada la vigencia y según sus permisos.
