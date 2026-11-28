/** Keyword set for syntax highlighting (mirror of the tokeniser's keywords). */
export const keywords = new Set([
  'IF', 'THEN', 'ELSE', 'ENDIF', 'CASE', 'OF', 'ENDCASE', 'OTHERWISE', 'WHILE', 'ENDWHILE',
  'REPEAT', 'UNTIL', 'FOR', 'TO', 'STEP', 'NEXT', 'DECLARE', 'CONSTANT', 'TYPE', 'ENDTYPE',
  'ARRAY', 'SET', 'DEFINE', 'CLASS', 'ENDCLASS', 'PUBLIC', 'PRIVATE', 'PROCEDURE',
  'ENDPROCEDURE', 'FUNCTION', 'ENDFUNCTION', 'RETURNS', 'RETURN', 'CALL', 'INHERITS', 'SUPER',
  'NEW', 'INPUT', 'OUTPUT', 'PRINT', 'OPENFILE', 'READFILE', 'WRITEFILE', 'CLOSEFILE', 'SEEK',
  'GETRECORD', 'PUTRECORD', 'READ', 'WRITE', 'APPEND', 'RANDOM', 'TRUE', 'FALSE', 'AND', 'OR',
  'NOT', 'MOD', 'DIV', 'BYVAL', 'BYREF',
  'INTEGER', 'REAL', 'CHAR', 'STRING', 'BOOLEAN', 'DATE',
]);
