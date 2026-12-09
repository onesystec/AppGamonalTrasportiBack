-- Combustible de cada vehiculo de la flota actual (lo indico el Admin). Solo toca los que todavia no tienen el dato, asi que no pisa nada cargado a mano.
-- Benzina: 11 vehiculos; el resto de la lista (34) es diesel.
UPDATE "vehiculos"
SET "combustible" = 'BENZINA'
WHERE "combustible" IS NULL
  AND "targa" IN ('BR532ZP', 'CT413YE', 'CV627GV', 'DJ794JT', 'DK013LS', 'EL49520', 'ER643VY', 'FB309PR', 'FB390PR', 'GB502TP', 'GM267TJ');

UPDATE "vehiculos"
SET "combustible" = 'DIESEL'
WHERE "combustible" IS NULL
  AND "targa" IN (
    'DH950ZM', 'DZ923BS', 'ED363YZ', 'EG403NT', 'EM504JT', 'ES270BA', 'ES638NF', 'EX030XG', 'EZ009PN', 'FG133WJ',
    'FG346WJ', 'FM153VE', 'FM342HY', 'FN505ZH', 'FY032BD', 'FY592SE', 'FY593SE', 'GA269SM', 'GD079DK', 'GE027AM',
    'GM089XH', 'GP390DZ', 'GP392DZ', 'GS042KA', 'GT190PX', 'GT894FF', 'GX627AV', 'GX945GX', 'GZ048NR', 'GZ719WV',
    'GZ992SA', 'HC870KN', 'HE364YF', 'NOLEGGIO/OTRO'
  );
